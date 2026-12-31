import { createHmac, timingSafeEqual } from 'node:crypto'
import { FieldValue } from 'firebase-admin/firestore'
import {
  getAdminFirestore,
  ServerHttpError,
} from '@/lib/server/auth'

export type CouponDiscount = 30 | 50 | 70 | 100

type ZainpayResponse<T> = {
  code?: string
  data?: T
  description?: string
  status?: string
}

type ZainpayVerification = {
  depositedAmount?: number | string
  txnRef?: string
  txnStatus?: string
}

const ALLOWED_DISCOUNTS: CouponDiscount[] = [30, 50, 70, 100]

function zainpayBaseUrl() {
  return (
    process.env.ZAINPAY_BASE_URL ||
    (process.env.ZAINPAY_ENVIRONMENT === 'live'
      ? 'https://api.zainpay.ng'
      : 'https://sandbox.zainpay.ng')
  ).replace(/\/$/, '')
}

function zainpayPrivateKey() {
  const key = process.env.ZAINPAY_PRIVATE_KEY
  if (!key) {
    throw new ServerHttpError('Zainpay is not configured on the server.', 503)
  }

  return key
}

function zainpayWebhookSecret() {
  return process.env.ZAINPAY_WEBHOOK_SECRET || zainpayPrivateKey()
}

export function zainpayZainboxCode() {
  const code = process.env.ZAINPAY_ZAINBOX_CODE
  if (!code) {
    throw new ServerHttpError('Zainpay is not configured on the server.', 503)
  }

  return code
}

export function verifyZainpayWebhookSignature(
  rawBody: string,
  signature: string,
) {
  const secret = zainpayWebhookSecret()
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex')
  const receivedBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)

  return (
    receivedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(receivedBuffer, expectedBuffer)
  )
}

export function normalizeCouponCode(value: string) {
  return value.trim().toUpperCase()
}

export function getCouponDiscount(course: Record<string, unknown>) {
  const discount = course.couponDiscount
  if (
    typeof discount !== 'number' ||
    !ALLOWED_DISCOUNTS.includes(discount as CouponDiscount)
  ) {
    return null
  }
  return discount as CouponDiscount
}

export function validateCourseCoupon(
  course: Record<string, unknown>,
  submittedCode: string,
) {
  const code = normalizeCouponCode(submittedCode)
  if (!code) return null

  const storedCode =
    typeof course.couponCode === 'string'
      ? normalizeCouponCode(course.couponCode)
      : ''
  const discount = getCouponDiscount(course)

  if (!storedCode || !discount || code !== storedCode) {
    throw new ServerHttpError('The coupon code is invalid.', 400)
  }

  return discount
}

export function calculateDiscountedAmount(
  price: number,
  discount: CouponDiscount | null,
) {
  if (discount === null) return Math.round(price * 100) / 100
  return Math.round(price * (100 - discount) * 100) / 100
}

export async function initializeZainpayPayment(input: {
  amount: number
  callbackUrl: string
  email: string
  mobileNumber: string
  txnRef: string
}) {
  const response = await fetch(
    `${zainpayBaseUrl()}/zainbox/card/initialize/payment`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${zainpayPrivateKey()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: Math.round(input.amount).toString(),
        callBackUrl: input.callbackUrl,
        currencyCode: 'NGN',
        emailAddress: input.email,
        mobileNumber: input.mobileNumber,
        paymentChannels: ['card', 'bank_transfer'],
        txnRef: input.txnRef,
        zainboxCode: zainpayZainboxCode(),
        allowRecurringPayment: false,
      }),
      cache: 'no-store',
    },
  )

  const result = (await response.json()) as ZainpayResponse<string>
  if (!response.ok || result.code !== '00' || typeof result.data !== 'string') {
    console.error('Zainpay initialization failed:', response.status, result)
    throw new ServerHttpError(
      'Zainpay could not start this payment. Please try again.',
      502,
    )
  }

  return result.data
}

export async function verifyZainpayPayment(txnRef: string) {
  const response = await fetch(
    `${zainpayBaseUrl()}/virtual-account/wallet/deposit/verify/v2/${encodeURIComponent(txnRef)}`,
    {
      headers: {
        Authorization: `Bearer ${zainpayPrivateKey()}`,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
    },
  )

  const result = (await response.json()) as ZainpayVerification & {
    code?: string
    description?: string
    data?: ZainpayVerification
  }

  if (response.status === 400) {
    return { pending: true as const }
  }
  if (!response.ok) {
    console.error('Zainpay verification failed:', response.status, result)
    throw new ServerHttpError('Zainpay could not verify this payment.', 502)
  }

  const verification = result.data || result
  if (
    typeof verification.depositedAmount !== 'number' &&
    typeof verification.depositedAmount !== 'string'
  ) {
    throw new ServerHttpError('Zainpay returned an invalid payment result.', 502)
  }

  return {
    pending: false as const,
    depositedAmount: Number(verification.depositedAmount),
    txnRef: verification.txnRef || txnRef,
  }
}

export async function fulfillZainpayPayment(input: {
  txnRef: string
  amount: number
  courseId: string
  userId: string
  courseTitle: string
  email: string
  couponDiscount: CouponDiscount | null
}) {
  const db = getAdminFirestore()
  const intentRef = db.collection('zainpayPaymentIntents').doc(input.txnRef)
  const userRef = db.collection('users').doc(input.userId)
  const enrollmentRef = db.collection('enrollments').doc(input.txnRef)

  await db.runTransaction(async (transaction) => {
    const intentSnapshot = await transaction.get(intentRef)
    if (!intentSnapshot.exists) {
      throw new ServerHttpError('Payment intent was not found.', 404)
    }

    const intent = intentSnapshot.data()!
    if (
      intent.courseId !== input.courseId ||
      intent.userId !== input.userId ||
      Number(intent.amount) !== input.amount
    ) {
      throw new ServerHttpError('Payment details do not match.', 409)
    }

    if (intent.status === 'completed') return

    transaction.update(userRef, {
      enrolledCourses: FieldValue.arrayUnion(input.courseId),
    })
    transaction.set(enrollmentRef, {
      courseId: input.courseId,
      courseTitle: input.courseTitle,
      userId: input.userId,
      email: input.email,
      amount: input.amount,
      reference: input.txnRef,
      status: 'completed',
      paymentProvider: 'zainpay',
      couponDiscount: input.couponDiscount,
      completedAt: FieldValue.serverTimestamp(),
    })
    transaction.update(intentRef, {
      status: 'completed',
      completedAt: FieldValue.serverTimestamp(),
    })
  })
}

export async function fulfillCouponEnrollment(input: {
  courseId: string
  userId: string
  courseTitle: string
  email: string
  couponDiscount: CouponDiscount
}) {
  const db = getAdminFirestore()
  const reference = `COUPON-${input.userId}-${input.courseId}`
  const userRef = db.collection('users').doc(input.userId)
  const enrollmentRef = db.collection('enrollments').doc(reference)

  await db.runTransaction(async (transaction) => {
    transaction.update(userRef, {
      enrolledCourses: FieldValue.arrayUnion(input.courseId),
    })
    transaction.set(enrollmentRef, {
      courseId: input.courseId,
      courseTitle: input.courseTitle,
      userId: input.userId,
      email: input.email,
      amount: 0,
      reference,
      status: 'completed',
      paymentProvider: 'coupon',
      couponDiscount: input.couponDiscount,
      completedAt: FieldValue.serverTimestamp(),
    })
  })
}
