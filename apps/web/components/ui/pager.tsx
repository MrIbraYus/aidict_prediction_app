'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cx } from '@/lib/format'

/** Page numbers to show: first, last, and two either side of the current page, with gaps marked by null. */
function numbers(page: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2].filter((n) => n >= 1 && n <= pages))
  const sorted = [...keep].sort((a, b) => a - b)
  const out: (number | null)[] = []
  sorted.forEach((n, i) => {
    if (i && n - sorted[i - 1] > 1) out.push(null)
    out.push(n)
  })
  return out
}

/**
 * Previous / Next, page numbers and a "Go to page" menu. `query` is the current search string without `page`,
 * so filters and search stay applied while paging.
 */
export function Pager({ basePath, query, page, pages, total, perPage }: { basePath: string; query: string; page: number; pages: number; total: number; perPage: number }) {
  const router = useRouter()
  if (pages <= 1) return null
  const href = (n: number) => {
    const q = new URLSearchParams(query)
    if (n > 1) q.set('page', String(n))
    else q.delete('page')
    const s = q.toString()
    return s ? `${basePath}?${s}` : basePath
  }
  const from = (page - 1) * perPage + 1
  const to = Math.min(total, page * perPage)
  const btn = 'inline-flex h-9 min-w-9 items-center justify-center gap-1 rounded-xl border px-2.5 text-[13px] font-semibold transition-colors'
  return (
    <nav aria-label="Pages" className="flex flex-col gap-3 border-t border-line px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="text-[12.5px] text-fg-3">
        Showing <b className="num text-fg-2">{from}–{to}</b> of <b className="num text-fg-2">{total}</b>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {page > 1 ? (
          <Link href={href(page - 1)} className={cx(btn, 'border-line text-fg-2 hover:bg-surface-2')} aria-label="Previous page">
            <ChevronLeft className="size-4" /> Previous
          </Link>
        ) : (
          <span className={cx(btn, 'border-line text-fg-3 opacity-40')} aria-disabled>
            <ChevronLeft className="size-4" /> Previous
          </span>
        )}
        <div className="hidden items-center gap-1.5 sm:flex">
          {numbers(page, pages).map((n, i) =>
            n === null ? (
              <span key={`gap${i}`} className="px-1 text-fg-3">…</span>
            ) : (
              <Link key={n} href={href(n)} aria-current={n === page ? 'page' : undefined} className={cx(btn, 'num', n === page ? 'border-brand bg-brand text-white' : 'border-line text-fg-2 hover:bg-surface-2')}>
                {n}
              </Link>
            ),
          )}
        </div>
        <select
          value={page}
          onChange={(e) => router.push(href(Number(e.target.value)))}
          aria-label="Go to page"
          className="h-9 rounded-xl border border-line bg-surface-2 px-2 text-[16px] sm:text-[13px]"
        >
          {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              Page {n} of {pages}
            </option>
          ))}
        </select>
        {page < pages ? (
          <Link href={href(page + 1)} className={cx(btn, 'border-line text-fg-2 hover:bg-surface-2')} aria-label="Next page">
            Next <ChevronRight className="size-4" />
          </Link>
        ) : (
          <span className={cx(btn, 'border-line text-fg-3 opacity-40')} aria-disabled>
            Next <ChevronRight className="size-4" />
          </span>
        )}
      </div>
    </nav>
  )
}
