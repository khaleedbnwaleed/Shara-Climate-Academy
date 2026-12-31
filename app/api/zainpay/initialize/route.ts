import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import {
  authenticateRequest,
  getAdminFirestore,
  getCourse,
  ServerHttpError,
  serverErrorResponse,
  serverTimestamp,
} from '@/lib/server/auth'
import {
  calculateDiscountedAmount,
  initializeZainpayPayment,
  normalizeCouponCode,
  validateCourseCoupon,
} from '@/lib/server/zainpay'

export const runtime = 'nodejs'

function createTxnRef() {
  return `SCA-${Date.now()}-${randomUUID().replace(/-/g, '').slice(0, 12)}`
}

export async function POST(request: NextRequest) {
  try {
    const user = await authenticateRequest(request)
    const body = await request.json()
    const courseId = body?.courseId
    const couponCode =
      typeof body?.couponCode === 'string' ? body.couponCode : ''
    const mobileNumber =
      typeof body?.mobileNumber === 'string' ? body.mobileNumber.trim() : ''

    if (typeof courseId !== 'string') {
      throw new ServerHttpError('Course ID is required.', 400)
    }
    if (!/^0\d{10}$/.test(mobileNumber)) {
      throw new ServerHttpError(
        'Enter a valid Nigerian mobile number (11 digits starting with 0).',
        400,
      )
    }
    if (!user.email) {
      throw new ServerHttpError('A valid account email is required.', 400)
    }

    const { course } = await getCourse(courseId)
    const price = Number(course.price)
    if (!Number.isFinite(price) || price <= 0) {
      throw new ServerHttpError('This course is free.', 400)
    }

    const discount = validateCourseCoupon(course, couponCode)
    const amount = calculateDiscountedAmount(price, discount)

    if (amount === 0) {
      const { fulfillCouponEnrollment } = await import('@/lib/server/zainpay')
      await fulfillCouponEnrollment({
        courseId,
        userId: user.uid,
        courseTitle:
          typeof course.title === 'string' ? course.title : 'Course',
        email: user.email,
        couponDiscount: discount!,
      })
      return Response.json({ enrolled: true })
    }

    const txnRef = createTxnRef()
    const callbackUrl = `${request.nextUrl.origin}/payment/callback?txnRef=${encodeURIComponent(txnRef)}`
    const intentRef = getAdminFirestore()
      .collection('zainpayPaymentIntents')
      .doc(txnRef)

    await intentRef.set({
      txnRef,
      courseId,
      courseTitle:
        typeof course.title === 'string' ? course.title : 'Course',
      userId: user.uid,
      email: user.email,
      amount,
      originalAmount: price,
      couponCode: normalizeCouponCode(couponCode),
      couponDiscount: discount,
      status: 'pending',
      createdAt: serverTimestamp(),
    })

    let redirectUrl: string
    try {
      redirectUrl = await initializeZainpayPayment({
        amount,
        callbackUrl,
        email: user.email,
        mobileNumber,
        txnRef,
      })
    } catch (error) {
      await intentRef.update({
        status: 'failed',
        failedAt: serverTimestamp(),
      })
      throw error
    }

    return Response.json({ redirectUrl })
  } catch (error) {
    return serverErrorResponse(error)
  }
}
