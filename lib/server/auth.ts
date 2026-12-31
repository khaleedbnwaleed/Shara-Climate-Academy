import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import type { NextRequest } from 'next/server'

export class ServerHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ServerHttpError'
  }
}

export type AuthenticatedUser = {
  uid: string
  role: string
  name: string
  email?: string
  approved?: boolean
}

export type CourseRecord = {
  id: string
  title?: string
  price?: number
  [key: string]: unknown
}

export function getAdminApp() {
  const encodedAccount = process.env.FIREBASE_ADMIN_SERVICE_ACCOUNT_BASE64
  if (!encodedAccount) {
    throw new ServerHttpError('Server authentication is not configured.', 503)
  }

  const appName = 'shara-admin'
  let app = getApps().find((registeredApp) => registeredApp.name === appName)

  if (!app) {
    try {
      const serviceAccount = JSON.parse(
        Buffer.from(encodedAccount, 'base64').toString('utf8'),
      )
      app = initializeApp(
        {
          credential: cert(serviceAccount),
          projectId: serviceAccount.project_id,
        },
        appName,
      )
    } catch (error) {
      console.error('Firebase Admin initialization failed:', error)
      throw new ServerHttpError(
        'Server authentication is not configured correctly.',
        503,
      )
    }
  }

  return app
}

export function getAdminFirestore() {
  return getFirestore(getAdminApp())
}

export async function authenticateRequest(
  request: NextRequest,
): Promise<AuthenticatedUser> {
  const authorization = request.headers.get('authorization')
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) throw new ServerHttpError('Sign in is required.', 401)

  try {
    const decodedToken = await getAuth(getAdminApp()).verifyIdToken(token, true)
    const userSnapshot = await getAdminFirestore()
      .collection('users')
      .doc(decodedToken.uid)
      .get()
    if (!userSnapshot.exists) {
      throw new ServerHttpError('User profile was not found.', 403)
    }

    const data = userSnapshot.data()!
    if (data.status === 'inactive' || data.status === 'disabled') {
      throw new ServerHttpError('This account is not active.', 403)
    }

    return {
      uid: decodedToken.uid,
      role: typeof data.role === 'string' ? data.role : '',
      name: typeof data.name === 'string' ? data.name : '',
      email: typeof data.email === 'string' ? data.email : undefined,
      approved: data.approved === true,
    }
  } catch (error) {
    if (error instanceof ServerHttpError) throw error
    console.error('Firebase token verification failed:', error)
    throw new ServerHttpError(
      'Your session could not be verified. Please sign in again.',
      401,
    )
  }
}

export async function getCourse(courseId: string): Promise<{
  ref: FirebaseFirestore.DocumentReference
  course: CourseRecord
}> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(courseId)) {
    throw new ServerHttpError('Invalid course identifier.', 400)
  }

  const db = getAdminFirestore()
  const ref = db.collection('courses').doc(courseId)
  const snapshot = await ref.get()
  if (!snapshot.exists) {
    throw new ServerHttpError('Course was not found.', 404)
  }

  return {
    ref,
    course: { id: snapshot.id, ...snapshot.data() } as CourseRecord,
  }
}

export function serverTimestamp() {
  return FieldValue.serverTimestamp()
}

export function serverErrorResponse(error: unknown) {
  if (error instanceof ServerHttpError) {
    return Response.json({ error: error.message }, { status: error.status })
  }
  console.error('Unexpected server error:', error)
  return Response.json(
    { error: 'The request failed. Please try again later.' },
    { status: 500 },
  )
}
