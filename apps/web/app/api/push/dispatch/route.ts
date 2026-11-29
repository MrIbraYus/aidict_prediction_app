import { timingSafeEqual } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { dispatchPendingPush } from '@/lib/push'

export const dynamic = 'force-dynamic'

/**
 * Sends pending notifications as pushes. Called by the data pipeline after it creates notifications (e.g. settled
 * picks). Protected by PUSH_DISPATCH_SECRET sent as "Authorization: Bearer <secret>"; anything else gets a 401.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.PUSH_DISPATCH_SECRET ?? ''
  if (secret.length < 24) return NextResponse.json({ error: 'not configured' }, { status: 503 })
  const given = Buffer.from(request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '')
  const expected = Buffer.from(secret)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const result = await dispatchPendingPush(10)
  return NextResponse.json(result)
}
