import { NextResponse, type NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { SUPABASE_KEY, SUPABASE_URL, supabaseConfigured } from './lib/supabase/env'

const SEEN = 'aidict-seen'
// Same names as lib/signup-guard.ts (kept here so the proxy does not import server-only code).
const DEVICE = 'aidict-did'
const NEW_DEVICE_HEADER = 'x-aidict-new-device'
const PUBLIC = ['/login', '/signup', '/forgot', '/reset-password', '/auth/callback', '/setup', '/responsible', '/about', '/api/push/dispatch']

/** Refreshes the Supabase session on every request and keeps private pages behind sign-in. */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname
  const secure = request.nextUrl.protocol === 'https:'
  // Device ID for the sign-up rule "one account per phone or computer": a random ID kept in a long-lived cookie.
  // When the browser did not send one, the new ID is passed on with a marker so sign-up can require a real cookie.
  request.headers.delete(NEW_DEVICE_HEADER)
  const newDevice = request.cookies.has(DEVICE) ? null : crypto.randomUUID()
  if (newDevice) {
    request.cookies.set(DEVICE, newDevice)
    request.headers.set(NEW_DEVICE_HEADER, '1')
  }
  const finish = (res: NextResponse) => {
    if (newDevice) res.cookies.set(DEVICE, newDevice, { path: '/', maxAge: 60 * 60 * 24 * 730, httpOnly: true, sameSite: 'lax', secure })
    return res
  }
  // Email links fall back to the Site URL when /auth/callback is not on Supabase's redirect allow-list: finish sign-in anyway.
  const code = request.nextUrl.searchParams.get('code')
  if (code && path !== '/auth/callback') {
    const to = new URL('/auth/callback', request.url)
    to.searchParams.set('code', code)
    to.searchParams.set('next', path === '/' ? '/' : path)
    return finish(NextResponse.redirect(to))
  }
  if (!supabaseConfigured()) {
    return finish(path.startsWith('/setup') ? NextResponse.next({ request }) : NextResponse.redirect(new URL('/setup', request.url)))
  }
  let response = NextResponse.next({ request })
  const supabase = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
      },
    },
  })
  const { data } = await supabase.auth.getUser()
  // Deactivated accounts are signed out on their next request, even if their session token has not expired yet.
  if (data.user?.banned_until && new Date(data.user.banned_until).getTime() > Date.now()) {
    await supabase.auth.signOut()
    const out = NextResponse.redirect(new URL('/login?error=deactivated', request.url))
    response.cookies.getAll().forEach((c) => out.cookies.set(c))
    return finish(out)
  }
  const isPublic = PUBLIC.some((p) => path === p || path.startsWith(p + '/'))
  if (!data.user && !isPublic) {
    const to = new URL('/login', request.url)
    if (path !== '/') to.searchParams.set('next', path)
    return finish(NextResponse.redirect(to))
  }
  if (data.user && (path === '/login' || path === '/signup')) return finish(NextResponse.redirect(new URL('/', request.url)))
  // "Last seen" for the owner's Users page: at most one write every 2 minutes per browser (a short-lived marker cookie).
  if (data.user && !request.cookies.has(SEEN)) {
    const { error } = await supabase.rpc('touch_last_seen')
    if (!error) response.cookies.set(SEEN, '1', { path: '/', maxAge: 120, httpOnly: true, sameSite: 'lax', secure })
  }
  return finish(response)
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|brand/|sounds/|icons/|sw\\.js|manifest\\.webmanifest|.*\\.(?:png|svg|jpg|wav|ico)$).*)'],
}
