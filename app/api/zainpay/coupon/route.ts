import { NextRequest } from 'next/server'
import {
  authenticateRequest,
  getCourse,
  ServerHttpError,
  serverErrorResponse,
} from '@/lib/server/auth'
import {
  calculateDiscountedAmount,
  validateCourseCoupon,
} from '@/lib/server/zainpay'

export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  try {
    await authenticateRequest(request)
    const body = await request.json()
    const courseId = body?.courseId
    const couponCode =
      typeof body?.couponCode === 'string' ? body.couponCode : ''

    if (typeof courseId !== 'string') {
      throw new ServerHttpError('Course ID is required.', 400)
    }

    const { course } = await getCourse(courseId)
    const price = Number(course.price)
    if (!Number.isFinite(price) || price <= 0) {
      throw new ServerHttpError('This course is free.', 400)
    }

    const discount = validateCourseCoupon(course, couponCode)
    const amount = calculateDiscountedAmount(price, discount)

    return Response.json({
      discount: discount || 0,
      amount,
      originalAmount: price,
    })
  } catch (error) {
    return serverErrorResponse(error)
  }
}
