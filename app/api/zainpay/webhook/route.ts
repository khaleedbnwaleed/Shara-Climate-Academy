import {
  fulfillZainpayPayment,
  verifyZainpayPayment,
  verifyZainpayWebhookSignature,
} from '@/lib/server/zainpay'
import {
  getAdminFirestore,
  ServerHttpError,
  serverErrorResponse,
} from '@/lib/server/auth'

export const runtime = 'nodejs'

type ZainpayWebhook = {
  event?: string
  data?: {
    txnRef?: string
    depositedAmount?: number | string
  }
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.text()
    const signature = request.headers.get('zainpay-signature') || ''
    if (!verifyZainpayWebhookSignature(rawBody, signature)) {
      throw new ServerHttpError('Invalid Zainpay signature.', 401)
    }

    const payload = JSON.parse(rawBody) as ZainpayWebhook
    if (payload.event !== 'deposit.success' || !payload.data?.txnRef) {
      return Response.json({ received: true })
    }

    const txnRef = payload.data.txnRef
    const intentSnapshot = await getAdminFirestore()
      .collection('zainpayPaymentIntents')
      .doc(txnRef)
      .get()
    if (!intentSnapshot.exists) return Response.json({ received: true })

    const intent = intentSnapshot.data()!
    let amount = Number(payload.data.depositedAmount) / 100
    if (!Number.isFinite(amount)) {
      const verification = await verifyZainpayPayment(txnRef)
      if (verification.pending) return Response.json({ received: true })
      amount = verification.depositedAmount / 100
    }

    if (Math.abs(amount - Number(intent.amount)) > 0.01) {
      console.error('Zainpay webhook amount mismatch:', txnRef)
      return Response.json({ received: true })
    }

    await fulfillZainpayPayment({
      txnRef,
      amount: Number(intent.amount),
      courseId: intent.courseId,
      userId: intent.userId,
      courseTitle: intent.courseTitle,
      email: intent.email,
      couponDiscount: intent.couponDiscount,
    })

    return Response.json({ received: true })
  } catch (error) {
    return serverErrorResponse(error)
  }
}
