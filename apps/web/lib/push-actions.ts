'use server'
import { z } from 'zod'
import { createServiceClient, getUser } from './supabase/server'
import { isPushEndpoint, pushConfigured, pushToUser } from './push'

type Result = { ok: boolean; error?: string }
const MAX_DEVICES = 10

const Subscription = z.object({
  endpoint: z.url().max(1000).refine(isPushEndpoint, 'Unsupported push service'),
  keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}={0,2}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{16,30}={0,2}$/) }),
})

/** Saves this browser's push subscription for the signed-in member (moving it if someone else used this phone before). */
export async function savePushSubscription(input: unknown): Promise<Result> {
  const user = await getUser()
  if (!user) return { ok: false, error: 'Sign in to turn on notifications.' }
  if (!pushConfigured()) return { ok: false, error: 'Notifications are not available yet. Please try again later.' }
  const parsed = Subscription.safeParse(input)
  if (!parsed.success) return { ok: false, error: 'This browser returned a subscription Aidict cannot use.' }
  const { endpoint, keys } = parsed.data
  const db = createServiceClient()
  await db.from('push_subscriptions').delete().eq('endpoint', endpoint).neq('user_id', user.id)
  const { error } = await db
    .from('push_subscriptions')
    .upsert({ user_id: user.id, platform: 'web', endpoint, keys, last_seen_at: new Date().toISOString() }, { onConflict: 'endpoint' })
  if (error) {
    console.error('[push] could not save subscription', error.code)
    return { ok: false, error: 'Notifications could not be turned on. Please try again.' }
  }
  // Keep the newest devices only.
  const { data: all } = await db.from('push_subscriptions').select('id').eq('user_id', user.id).order('last_seen_at', { ascending: false })
  const extra = (all ?? []).slice(MAX_DEVICES).map((r) => r.id)
  if (extra.length) await db.from('push_subscriptions').delete().in('id', extra)
  return { ok: true }
}

/** Turns notifications off for this browser. */
export async function removePushSubscription(endpoint: string): Promise<Result> {
  const user = await getUser()
  if (!user) return { ok: false, error: 'Sign in first.' }
  const e = z.string().max(1000).safeParse(endpoint)
  if (!e.success) return { ok: false, error: 'Unknown device' }
  await createServiceClient().from('push_subscriptions').delete().eq('user_id', user.id).eq('endpoint', e.data)
  return { ok: true }
}

const lastTest = new Map<string, number>()

/** Sends a test notification to all of the member's devices (at most one every 20 seconds). */
export async function sendTestPush(): Promise<Result & { sent?: number }> {
  const user = await getUser()
  if (!user) return { ok: false, error: 'Sign in first.' }
  const now = Date.now()
  if (now - (lastTest.get(user.id) ?? 0) < 20_000) return { ok: false, error: 'Wait a few seconds before sending another test.' }
  lastTest.set(user.id, now)
  const r = await pushToUser(user.id, { title: 'Aidict notifications are on', body: 'You will get alerts like this on this device.', url: '/notifications', tag: 'aidict-test' })
  if (!r.devices) return { ok: false, error: 'No device is set up for notifications on this account yet.' }
  if (!r.sent) return { ok: false, error: 'The push service did not accept the test. Turn notifications off and on again.' }
  return { ok: true, sent: r.sent }
}
