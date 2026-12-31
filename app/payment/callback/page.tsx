'use client'

import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { auth } from '@/lib/firebase'
import { useAuth } from '@/context/auth-context'

function ZainpayCallbackContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const txnRef = searchParams.get('txnRef')
  const { isLoading } = useAuth()
  const [status, setStatus] = useState<'checking' | 'pending' | 'error'>(
    'checking',
  )
  const [message, setMessage] = useState('Verifying your payment...')

  const verifyPayment = async () => {
    if (!txnRef) {
      setStatus('error')
      setMessage('The payment reference is missing.')
      return
    }

    try {
      const token = await auth.currentUser?.getIdToken()
      if (!token) {
        router.replace(
          `/login?redirect=${encodeURIComponent(`/payment/callback?txnRef=${txnRef}`)}`,
        )
        return
      }

      setStatus('checking')
      setMessage('Verifying your payment...')
      const response = await fetch('/api/zainpay/verify', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ txnRef }),
      })
      const result = await response.json()

      if (response.ok && result.status === 'completed') {
        router.replace(`/courses/${result.courseId}`)
        return
      }
      if (response.status === 202) {
        setStatus('pending')
        setMessage(
          'Your payment is still processing. It may take a few moments to confirm.',
        )
        return
      }

      setStatus('error')
      setMessage(result.error || 'Payment verification failed.')
    } catch {
      setStatus('error')
      setMessage('Unable to verify your payment. Please try again.')
    }
  }

  useEffect(() => {
    if (!isLoading) verifyPayment()
  }, [isLoading, txnRef])

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-2xl border p-6 text-center">
        <h1 className="text-2xl font-bold">Zainpay Payment</h1>
        <p className="mt-3 text-muted-foreground">{message}</p>
        {status === 'pending' && (
          <button
            onClick={verifyPayment}
            className="mt-5 rounded-lg bg-green-700 px-4 py-2 text-white"
          >
            Check again
          </button>
        )}
        {status === 'error' && (
          <button
            onClick={() => router.push('/courses')}
            className="mt-5 rounded-lg border px-4 py-2"
          >
            Back to courses
          </button>
        )}
      </div>
    </main>
  )
}

export default function ZainpayCallbackPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen flex items-center justify-center p-6">
          <p>Verifying your payment...</p>
        </main>
      }
    >
      <ZainpayCallbackContent />
    </Suspense>
  )
}
