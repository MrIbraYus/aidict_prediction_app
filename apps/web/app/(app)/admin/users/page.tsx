import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { viewer, viewerTimeZone } from '@/lib/data'
import { displayName, isUsernameLogin } from '@/lib/identity'
import { fmt, fmtDate, relTime } from '@/lib/format'
import { createServiceClient } from '@/lib/supabase/server'
import { Badge, Card, CardHeader, EmptyState, Kpi, PageHeader, Table, Td, Th } from '@/components/ui/primitives'
import { UserControls } from '@/components/user-controls'
import { Pager } from '@/components/ui/pager'
import { AccessControl } from '@/components/access-control'
import { accessFrom, expiringSoon, timeLeft, type AccessPlan } from '@/lib/access'

export const metadata: Metadata = { title: 'Users' }
export const dynamic = 'force-dynamic'

const PER_PAGE = 20
const ONLINE_MS = 5 * 60_000 // used the app in the last 5 minutes
const DAY_MS = 86_400_000

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ q?: string; s?: string; a?: string; o?: string; page?: string }> }) {
  const me = await viewer()
  if (!me.admin) notFound()
  const sp = await searchParams
  const tz = await viewerTimeZone()
  const db = createServiceClient()
  const [{ data, error }, { data: accessRows }, { data: profiles }] = await Promise.all([
    db.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    db.from('user_access').select('user_id,plan,access_until'),
    db.from('user_profiles').select('user_id,last_seen_at'),
  ])
  const seenBy = new Map((profiles ?? []).map((r) => [r.user_id as string, (r.last_seen_at as string | null) ?? null]))
  const accessBy = new Map((accessRows ?? []).map((r) => [r.user_id as string, r as { plan: AccessPlan; access_until: string | null }]))
  const now = Date.now()
  const all = (data?.users ?? [])
    .map((u) => {
      const banned = !!u.banned_until && new Date(u.banned_until).getTime() > now
      const lastSeen = seenBy.get(u.id) ?? null
      const seenAgo = lastSeen ? now - new Date(lastSeen).getTime() : Infinity
      return {
        lastSeen, online: seenAgo <= ONLINE_MS, today: seenAgo <= DAY_MS, idle: seenAgo > 7 * DAY_MS,
        id: u.id, name: displayName(u.email), login: isUsernameLogin(u.email) ? 'username' : 'email', email: isUsernameLogin(u.email) ? null : u.email,
        owner: u.app_metadata?.owner === true, admin: u.app_metadata?.role === 'admin', created: u.created_at, lastSignIn: u.last_sign_in_at ?? null,
        status: banned ? 'deactivated' : u.email_confirmed_at ? 'active' : 'unconfirmed', me: u.id === me.user?.id,
        access: accessFrom(accessBy.get(u.id) ?? null, u.app_metadata?.role === 'admin'),
      }
    })
    .sort((a, b) => Number(b.owner) - Number(a.owner) || b.created.localeCompare(a.created))
  const q = (sp.q ?? '').trim().toLowerCase()
  const accessMatch = (u: (typeof all)[number]) =>
    !sp.a || (sp.a === 'trial' ? u.access.plan === 'trial' && u.access.active : sp.a === 'expiring' ? expiringSoon(u.access) : sp.a === 'expired' ? !u.access.active : u.access.plan === 'unlimited')
  const activityMatch = (u: (typeof all)[number]) => !sp.o || (sp.o === 'online' ? u.online : sp.o === 'today' ? u.today : u.idle)
  const users = all.filter((u) => (!q || u.name.toLowerCase().includes(q) || (u.email ?? '').toLowerCase().includes(q)) && (!sp.s || u.status === sp.s) && accessMatch(u) && activityMatch(u))
  const count = (s: string) => all.filter((u) => u.status === s).length
  const online = all.filter((u) => u.online).length
  // 20 accounts per page; filters and search apply to every account before paging.
  const pages = Math.max(1, Math.ceil(users.length / PER_PAGE))
  const page = Math.min(pages, Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1))
  const shown = users.slice((page - 1) * PER_PAGE, page * PER_PAGE)
  const query = new URLSearchParams(Object.entries({ q: sp.q, s: sp.s, a: sp.a, o: sp.o }).filter((e): e is [string, string] => !!e[1])).toString()
  const fullTime = (iso: string) => fmt(iso, tz, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  return (
    <>
      <PageHeader back={{ to: '/admin', label: 'Admin' }} eyebrow="Owner" title="Users" description="Everyone with an AIDICT account. Deactivated accounts cannot sign in; their data is kept until you delete them." />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Link href="/admin/users?o=online" className="col-span-2 rounded-[inherit] lg:col-span-1" aria-label="Show accounts online now">
          <Kpi
            label="Online now"
            className="h-full transition-colors hover:border-line-strong"
            value={<span className="inline-flex items-center gap-2">{online > 0 && <span className="size-2.5 rounded-full bg-success shadow-[0_0_0_4px_color-mix(in_srgb,var(--success)_22%,transparent)]" aria-hidden />}{online}</span>}
            sub={`${all.filter((u) => u.today).length} used the app in the last 24 h`}
          />
        </Link>
        <Kpi label="Accounts" value={all.length} />
        <Kpi label="Active" value={count('active')} />
        <Kpi label="Access ended" value={all.filter((u) => !u.access.active).length} sub={`${all.filter((u) => expiringSoon(u.access)).length} ending within 3 days`} />
        <Kpi label="Admins" value={all.filter((u) => u.admin).length} sub={`incl. you (${me.owner ? 'owner' : 'admin'})`} />
      </div>
      <Card>
        <CardHeader title="Accounts" eyebrow={users.length === all.length ? `${all.length} accounts` : `${users.length} of ${all.length} match`} />
        <form className="flex flex-wrap gap-2 px-5 pt-3" action="/admin/users">
          <input name="q" defaultValue={sp.q} placeholder="Search name or email" aria-label="Search accounts" className="h-9 w-full max-w-xs rounded-xl border border-line bg-surface-2 px-3 text-[16px] sm:text-[13px]" />
          <select name="s" defaultValue={sp.s ?? ''} aria-label="Status" className="h-9 rounded-xl border border-line bg-surface-2 px-2 text-[13px]">
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="deactivated">Deactivated</option>
            <option value="unconfirmed">Unconfirmed</option>
          </select>
          <select name="a" defaultValue={sp.a ?? ''} aria-label="Access" className="h-9 rounded-xl border border-line bg-surface-2 px-2 text-[13px]">
            <option value="">All access</option>
            <option value="trial">Free trial</option>
            <option value="expiring">Ending within 3 days</option>
            <option value="expired">Access ended</option>
            <option value="unlimited">Unlimited</option>
          </select>
          <select name="o" defaultValue={sp.o ?? ''} aria-label="Activity" className="h-9 rounded-xl border border-line bg-surface-2 px-2 text-[13px]">
            <option value="">Any activity</option>
            <option value="online">Online now</option>
            <option value="today">Active in the last 24 h</option>
            <option value="idle">Not seen for 7+ days</option>
          </select>
          <button className="h-9 rounded-xl border border-line px-3 text-[13px] font-semibold hover:bg-surface-2">Filter</button>
        </form>
        {error ? (
          <EmptyState title="Could not load accounts" body="The account service did not respond. Refresh the page to try again." />
        ) : users.length === 0 ? (
          <EmptyState title="No accounts match" />
        ) : (
          <Table className="mt-3">
            <thead>
              <tr>
                <Th>Account</Th>
                <Th>Role</Th>
                <Th>Status</Th>
                <Th>Last seen</Th>
                <Th>Last sign-in</Th>
                <Th>Access</Th>
                <Th>Joined</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            <tbody>
              {shown.map((u) => (
                <tr key={u.id}>
                  <Td className="font-semibold text-fg">
                    {u.name} {u.me && <span className="text-[11px] font-medium text-fg-3">(you)</span>}
                    <div className="text-[11px] font-medium text-fg-3">{u.email ?? 'username sign-in'}</div>
                  </Td>
                  <Td>{u.owner ? <Badge tone="brand">Owner</Badge> : u.admin ? <Badge tone="info">Admin</Badge> : <Badge>Member</Badge>}</Td>
                  <Td>
                    <Badge tone={u.status === 'active' ? 'success' : u.status === 'deactivated' ? 'danger' : 'warn'} dot>
                      {u.status}
                    </Badge>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {u.online ? (
                      <Badge tone="success" dot>Online now</Badge>
                    ) : u.lastSeen ? (
                      <span title={fullTime(u.lastSeen)}>{relTime(u.lastSeen)}</span>
                    ) : (
                      <span className="text-fg-3" title="No visit recorded since activity tracking started">not recorded yet</span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">{u.lastSignIn ? <span title={fullTime(u.lastSignIn)}>{relTime(u.lastSignIn)}</span> : <span className="text-fg-3">never</span>}</Td>
                  <Td>
                    <div className="space-y-1.5">
                      <Badge tone={u.access.plan === 'unlimited' ? 'brand' : !u.access.active ? 'danger' : expiringSoon(u.access) ? 'warn' : 'success'}>
                        {u.access.plan === 'unlimited' ? 'Unlimited' : `${u.access.plan === 'trial' ? 'Trial' : 'Period'} · ${timeLeft(u.access)}`}
                      </Badge>
                      {u.access.until && <div className="text-[11px] text-fg-3">{u.access.active ? 'until' : 'ended'} {fmtDate(u.access.until, tz)}</div>}
                      {!(u.me || u.owner || u.admin) && <AccessControl id={u.id} name={u.name} />}
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap">{fmtDate(u.created, tz)}</Td>
                  <Td>
                    <UserControls id={u.id} name={u.name} active={u.status !== 'deactivated'} isAdminUser={u.admin} canManageAdmins={me.owner} locked={u.me || u.owner || (u.admin && !me.owner)} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <Pager basePath="/admin/users" query={query} page={page} pages={pages} total={users.length} perPage={PER_PAGE} />
      </Card>
    </>
  )
}
