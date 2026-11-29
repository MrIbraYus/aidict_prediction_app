import 'server-only'
import { createHmac } from 'node:crypto'
import { cookies, headers } from 'next/headers'
import type { createServiceClient } from './supabase/server'

/** Cookie holding this browser's random device ID (set by the proxy on the first visit). */
export const DEVICE_COOKIE = 'aidict-did'
/** Set by the proxy when the device ID was created on this very request (no cookie was sent). */
export const NEW_DEVICE_HEADER = 'x-aidict-new-device'

export type SignupLimits = { one_per_device: boolean; per_network_24h: number }
export const DEFAULT_LIMITS: SignupLimits = { one_per_device: true, per_network_24h: 2 }

type Db = ReturnType<typeof createServiceClient>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Keyed hash, so the stored values cannot be turned back into a device ID or network address. */
function hash(kind: string, value: string) {
  const key = process.env.AIDICT_HASH_SECRET || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  return createHmac('sha256', key).update(`${kind}:${value}`).digest('hex')
}

/**
 * The visitor's network: their IPv4 address, or the /64 prefix of an IPv6 address (phones rotate the rest).
 * Read from the last X-Forwarded-For entry, which the hosting platform sets; private and local addresses are ignored.
 */
export function networkOf(h: Headers): string | null {
  const ip = (h.get('x-forwarded-for') ?? '').split(',').map((s) => s.trim()).filter(Boolean).pop()
  if (!ip) return null
  const v4 = ip.replace(/^::ffff:/i, '')
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) {
    const [a, b] = v4.split('.').map(Number)
    if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return null
    return v4
  }
  if (!ip.includes(':')) return null
  const [head, tail = ''] = ip.toLowerCase().split('%')[0].split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left
  if (groups.length !== 8) return null
  const first = parseInt(groups[0], 16)
  if (first === 0 || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return null // ::1, private, link-local
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':') + '::/64'
}

export async function readLimits(db: Db): Promise<SignupLimits> {
  const { data } = await db.from('app_settings').select('value').eq('key', 'signup_limits').maybeSingle()
  const v = (data?.value ?? {}) as Partial<SignupLimits>
  return {
    one_per_device: v.one_per_device ?? DEFAULT_LIMITS.one_per_device,
    per_network_24h: Number.isInteger(v.per_network_24h) ? Math.max(0, Number(v.per_network_24h)) : DEFAULT_LIMITS.per_network_24h,
  }
}

/** Hashed device and network of the current sign-up request, or an error when the browser blocks cookies. */
export async function currentOrigin(): Promise<{ device: string; network: string | null } | { error: string }> {
  const [jar, h] = await Promise.all([cookies(), headers()])
  const id = jar.get(DEVICE_COOKIE)?.value
  if (!id || !UUID.test(id) || h.get(NEW_DEVICE_HEADER) === '1')
    return { error: 'Please allow cookies for AIDICT in your browser, then reload this page and try again.' }
  const net = networkOf(h)
  return { device: hash('device', id.toLowerCase()), network: net ? hash('network', net) : null }
}

/** Applies the owner's rules: one account per device, and at most N new accounts per network in 24 hours. */
export async function checkOrigin(db: Db, origin: { device: string; network: string | null }): Promise<string | null> {
  const limits = await readLimits(db)
  if (limits.one_per_device) {
    const { count } = await db.from('signup_origins').select('user_id', { count: 'exact', head: true }).eq('device_hash', origin.device)
    if ((count ?? 0) > 0) return 'An account has already been created on this device. Please sign in instead.'
  }
  if (origin.network && limits.per_network_24h > 0) {
    const since = new Date(Date.now() - 86_400_000).toISOString()
    const { count } = await db.from('signup_origins').select('user_id', { count: 'exact', head: true }).eq('network_hash', origin.network).gte('created_at', since)
    if ((count ?? 0) >= limits.per_network_24h)
      return 'Too many accounts have been created from this network in the last 24 hours. Please try again tomorrow.'
  }
  return null
}

export async function recordOrigin(db: Db, userId: string, origin: { device: string; network: string | null }) {
  const { error } = await db.from('signup_origins').upsert({ user_id: userId, device_hash: origin.device, network_hash: origin.network })
  if (error) console.error('[signup-guard] could not record the sign-up origin:', error.code, error.message)
}
