import 'server-only'
import { sendNotification, setVapidDetails } from 'web-push'
import { createServiceClient } from './supabase/server'

/**
 * Web Push sender (VAPID). Works with every standard push service, including Apple's (web.push.apple.com) for
 * Home Screen apps on iOS 16.4+. Apple rejects a VAPID subject that is not a real mailto: address or https URL,
 * so set VAPID_SUBJECT in production (on Vercel the production URL is used when it is missing).
 */
const PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? ''
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? ''
const SUBJECT =
  process.env.VAPID_SUBJECT ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '') ||
  (process.env.NODE_ENV !== 'production' ? 'https://localhost' : '')

export const pushConfigured = () => PUBLIC_KEY.length > 80 && PRIVATE_KEY.length > 40 && /^(mailto:|https:\/\/)/.test(SUBJECT)

let ready = false
function setup() {
  if (!ready) {
    setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY)
    ready = true
  }
}

/** Push services browsers use. Subscriptions pointing anywhere else are refused, so the server never posts to other hosts. */
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', '.push.apple.com', '.push.services.mozilla.com', '.notify.windows.com']
export function isPushEndpoint(endpoint: string) {
  try {
    const u = new URL(endpoint)
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((h) => (h.startsWith('.') ? u.hostname.endsWith(h) : u.hostname === h))
  } catch {
    return false
  }
}

export type PushPayload = { title: string; body: string; url: string; tag?: string; timestamp?: number }
type Sub = { id: number; user_id: string; endpoint: string; keys: { p256dh: string; auth: string } }
type Db = ReturnType<typeof createServiceClient>

async function sendOne(sub: Sub, payload: PushPayload): Promise<'sent' | 'gone' | 'failed'> {
  if (!isPushEndpoint(sub.endpoint)) return 'gone'
  try {
    await sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), { TTL: 60 * 60 * 24, urgency: 'normal', timeout: 10_000 })
    return 'sent'
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode
    if (code === 404 || code === 410) return 'gone' // unsubscribed or expired: forget this device
    console.error('[push] delivery failed', code ?? (e as Error).message, new URL(sub.endpoint).hostname)
    return 'failed'
  }
}

async function subscriptionsFor(db: Db, userIds: string[]) {
  const { data } = await db.from('push_subscriptions').select('id,user_id,endpoint,keys').in('user_id', userIds).eq('platform', 'web').not('endpoint', 'is', null)
  const by = new Map<string, Sub[]>()
  for (const s of (data ?? []) as Sub[]) if (s.keys?.p256dh && s.keys?.auth) by.set(s.user_id, [...(by.get(s.user_id) ?? []), s])
  return by
}

async function forget(db: Db, ids: number[]) {
  if (ids.length) await db.from('push_subscriptions').delete().in('id', ids)
}

/** Sends one push to every device of one member. Returns how many devices received it. */
export async function pushToUser(userId: string, payload: PushPayload): Promise<{ sent: number; devices: number }> {
  if (!pushConfigured()) return { sent: 0, devices: 0 }
  setup()
  const db = createServiceClient()
  const subs = (await subscriptionsFor(db, [userId])).get(userId) ?? []
  const results = await Promise.all(subs.map((s) => sendOne(s, payload)))
  await forget(db, subs.filter((_, i) => results[i] === 'gone').map((s) => s.id))
  return { sent: results.filter((r) => r === 'sent').length, devices: subs.length }
}

const urlFor = (n: { fixture_id: number | null; category: string }) => (n.fixture_id ? `/match/${n.fixture_id}` : n.category === 'settled' ? '/my-picks' : '/notifications')

/**
 * Sends every pending notification as a push (claimed in batches, so two dispatchers never double-send).
 * Respects each member's per-category notification settings. Safe to call often; does nothing when idle.
 */
export async function dispatchPendingPush(maxBatches = 5) {
  const totals = { sent: 0, none: 0, muted: 0, failed: 0 }
  if (!pushConfigured()) return { ...totals, configured: false }
  setup()
  const db = createServiceClient()
  for (let b = 0; b < maxBatches; b++) {
    const { data, error } = await db.rpc('claim_push_batch', { p_limit: 200 })
    if (error) {
      console.error('[push] could not claim notifications', error.code)
      break
    }
    const rows = (data ?? []) as { id: number; user_id: string; category: string; title: string; body: string; fixture_id: number | null; created_at: string }[]
    if (!rows.length) break
    const users = [...new Set(rows.map((r) => r.user_id))]
    const [subs, { data: prefs }] = await Promise.all([subscriptionsFor(db, users), db.from('user_preferences').select('user_id,notification_prefs').in('user_id', users)])
    const prefBy = new Map((prefs ?? []).map((p) => [p.user_id as string, (p.notification_prefs ?? {}) as Record<string, boolean>]))
    const outcome = new Map<string, number[]>()
    const gone: number[] = []
    await Promise.all(
      rows.map(async (n) => {
        const mine = (subs.get(n.user_id) ?? []).filter((s) => !gone.includes(s.id))
        let status: 'sent' | 'none' | 'muted' | 'failed'
        if (prefBy.get(n.user_id)?.[n.category] === false) status = 'muted'
        else if (!mine.length) status = 'none'
        else {
          const payload: PushPayload = { title: n.title, body: n.body, url: urlFor(n), tag: `n${n.id}`, timestamp: new Date(n.created_at).getTime() }
          const r = await Promise.all(mine.map((s) => sendOne(s, payload)))
          mine.forEach((s, i) => r[i] === 'gone' && gone.push(s.id))
          status = r.includes('sent') ? 'sent' : r.every((x) => x === 'gone') ? 'none' : 'failed'
        }
        totals[status]++
        outcome.set(status, [...(outcome.get(status) ?? []), n.id])
      }),
    )
    await Promise.all([...outcome].map(([status, ids]) => db.from('notifications').update({ push_status: status }).in('id', ids)))
    await forget(db, [...new Set(gone)])
    if (rows.length < 200) break
  }
  return { ...totals, configured: true }
}
