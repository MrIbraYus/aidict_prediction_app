'use client'
import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, X } from 'lucide-react'

type Filters = { q: string; s: string; a: string; o: string }

const SELECT = 'h-9 rounded-xl border border-line bg-surface-2 px-2 text-[16px] sm:text-[13px]'

/**
 * Users page filters. Each choice applies at once (search after a short pause or Enter), the menus always show what the
 * list is filtered by (they come from the address), and changing a filter goes back to page 1.
 */
export function UserFilters({ current }: { current: Filters }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [q, setQ] = useState(current.q)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => setQ(current.q), [current.q])
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), [])

  const go = (patch: Partial<Filters>) => {
    if (timer.current) clearTimeout(timer.current)
    const next = { ...current, ...patch }
    const params = new URLSearchParams(Object.entries(next).filter(([, v]) => v.trim() !== ''))
    const s = params.toString()
    start(() => router.replace(s ? `/admin/users?${s}` : '/admin/users', { scroll: false }))
  }
  const onSearch = (v: string) => {
    setQ(v)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => go({ q: v.trim() }), 450)
  }
  const any = current.q || current.s || current.a || current.o

  return (
    <form
      className="flex flex-wrap items-center gap-2 px-5 pt-3"
      onSubmit={(e) => {
        e.preventDefault()
        go({ q: q.trim() })
      }}
    >
      <input
        type="search"
        value={q}
        onChange={(e) => onSearch(e.target.value)}
        placeholder="Search name or email"
        aria-label="Search accounts"
        enterKeyHint="search"
        className="h-9 w-full max-w-xs rounded-xl border border-line bg-surface-2 px-3 text-[16px] sm:text-[13px]"
      />
      <select value={current.s} onChange={(e) => go({ s: e.target.value })} aria-label="Status" className={SELECT}>
        <option value="">All statuses</option>
        <option value="active">Active</option>
        <option value="deactivated">Deactivated</option>
        <option value="unconfirmed">Unconfirmed</option>
      </select>
      <select value={current.a} onChange={(e) => go({ a: e.target.value })} aria-label="Access" className={SELECT}>
        <option value="">All access</option>
        <option value="trial">Free trial</option>
        <option value="expiring">Ending within 3 days</option>
        <option value="expired">Access ended</option>
        <option value="unlimited">Unlimited</option>
      </select>
      <select value={current.o} onChange={(e) => go({ o: e.target.value })} aria-label="Activity" className={SELECT}>
        <option value="">Any activity</option>
        <option value="online">Online now</option>
        <option value="today">Active in the last 24 h</option>
        <option value="idle">Not seen for 7+ days</option>
      </select>
      {any && (
        <button
          type="button"
          onClick={() => {
            setQ('')
            go({ q: '', s: '', a: '', o: '' })
          }}
          className="inline-flex h-9 items-center gap-1 rounded-xl border border-line px-3 text-[13px] font-semibold text-fg-2 hover:bg-surface-2"
        >
          <X className="size-3.5" /> Clear filters
        </button>
      )}
      {pending && <Loader2 className="size-4 animate-spin text-fg-3" aria-label="Updating list" />}
    </form>
  )
}
