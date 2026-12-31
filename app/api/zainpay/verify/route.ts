import { NextRequest } from 'next/server'
import {
  authenticateRequest,
  getAdminFirestore,
  ServerHttpError,
  serverErrorResponse,
} from '@/lib/server/auth'
import {
  fulfillZainpayPayment,
  verifyZainpayPayment,
} from '@/lib/server/zainpay'

export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  try {
    const user = await authenticateRequest(request)
    const body = await request.json()
    const txnRef = body?.txnRef
    if (typeof txnRef !== 'string') {
      throw new ServerHttpError('Transaction reference is required.', 400)
    }

    const intentSnapshot = await getAdminFirestore()
      .collection('zainpayPaymentIntents')
      .doc(txnRef)
      .get()
    if (!intentSnapshot.exists) {
      throw new ServerHttpError('Payment intent was not found.', 404)
    }

    const intent = intentSnapshot.data()!
    if (intent.userId !== user.uid) {
      throw new ServerHttpError('You cannot verify another user\'s payment.', 403)
    }

    const verification = await verifyZainpayPayment(txnRef)
    if (verification.pending) {
      return Response.json({ status: 'pending' }, { status: 202 })
    }

    const paidAmount = verification.depositedAmount / 100
    const expectedAmount = Number(intent.amount)
    if (
      !Number.isFinite(paidAmount) ||
      Math.abs(paidAmount - expectedAmount) > 0.01
    ) {
      throw new ServerHttpError('The payment amount does not match.', 409)
    }

    await fulfillZainpayPayment({
      txnRef,
      amount: expectedAmount,
      courseId: intent.courseId,
      userId: intent.userId,
      courseTitle: intent.courseTitle,
      email: intent.email,
      couponDiscount: intent.couponDiscount,
    })

    return Response.json({ status: 'completed', courseId: intent.courseId })
  } catch (error) {
    return serverErrorResponse(error)
  }
}
