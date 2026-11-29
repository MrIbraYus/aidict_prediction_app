import 'server-only'
import { after } from 'next/server'
import { dispatchPendingPush } from './push'
import { cache } from 'react'
import { cookies } from 'next/headers'
import { createClient, createServiceClient, getUser, isAdmin } from './supabase/server'
import { outcomeLabel } from './outcome-labels'
import { accessFrom, type Access } from './access'
import { settlePick, type PickResult } from './settle'
import { topScores } from './scores'
import type { CompetitionVM, FixtureVM, GateVM, MarketDefVM, MarketStatusVM, OutcomeVM, PickVM, SnapshotVM, TeamVM, X12 } from './types'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = any

/** Who is asking, once per request. Technical fields are only ever read for admins (server-side, after this check). */
export const viewer = cache(async () => {
  const user = await getUser()
  return { user, admin: isAdmin(user), owner: isAdmin(user) && user?.app_metadata?.owner === true }
})

/** Service-key client for owner-only fields. Throws unless the current viewer is an admin. */
async function adminDb() {
  if (!(await viewer()).admin) throw new Error('Admins only')
  return createServiceClient()
}

export async function viewerTimeZone(): Promise<string> {
  const c = (await cookies()).get('aidict-tz')?.value
  try {
    if (c) new Intl.DateTimeFormat('en-GB', { timeZone: c })
    return c || 'UTC'
  } catch {
    return 'UTC'
  }
}

const TEAM_COLS = 'id,name,short_name,tla,badge:team_badges(source_url,override_url,kind,contrast_hint)'
const FIXTURE_COLS = `id,kickoff_at,status,round,venue,season:seasons!inner(label,competition:competitions!inner(id,code,name,country,type,is_active)),
  home:teams!fixtures_home_team_id_fkey(${TEAM_COLS}),away:teams!fixtures_away_team_id_fkey(${TEAM_COLS}),result:match_results(ft_home,ft_away,ht_home,ht_away,is_final)`
// Columns a member may read (matches the grants in migration 0011).
const PICK_COLS = 'id,snapshot_id,rank,market_id,outcome_key,probability,reliability,confidence,lift,published_at,public_reasons,outcome:pick_outcomes(result)'

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null)
}

export function team(r: Row): TeamVM {
  const b = one(r.badge) as Row
  return { id: r.id, name: r.name, short: r.short_name || r.name, tla: r.tla, crest: b?.override_url || b?.source_url || null, kind: b?.kind ?? 'club-crest', contrast: b?.contrast_hint ?? null }
}

function competition(r: Row): CompetitionVM {
  return { id: r.id, code: r.code, name: r.name, country: r.country, type: r.type }
}

function fixture(r: Row): FixtureVM {
  const res = one(r.result) as Row
  return {
    id: r.id, kickoff: r.kickoff_at, status: r.status, round: r.round, venue: r.venue, season: r.season.label,
    competition: competition(r.season.competition), home: team(r.home), away: team(r.away),
    score: res ? [res.ft_home, res.ft_away] : null, ht: res && res.ht_home != null ? [res.ht_home, res.ht_away] : null, final: !!res?.is_final,
  }
}

function matrix(bp: number[] | null): number[][] {
  const m: number[][] = []
  for (let h = 0; h < 10; h++) m.push(Array.from({ length: 10 }, (_, a) => (bp?.[h * 10 + a] ?? 0) / 10000))
  return m
}

/** Latest snapshot per fixture with 1X2 probabilities. Model internals (inputs, hash, version) are attached for admins only. */
async function snapshotsFor(ids: number[]): Promise<Map<number, SnapshotVM>> {
  const out = new Map<number, SnapshotVM>()
  if (!ids.length) return out
  const sb = await createClient()
  const { data: snaps } = await sb
    .from('prediction_snapshots')
    .select('id,fixture_id,snapshot_at,horizon,lambda_home,lambda_away,score_matrix')
    .in('fixture_id', ids)
    .order('snapshot_at', { ascending: false })
  for (const s of snaps ?? []) {
    if (out.has(s.fixture_id)) continue
    out.set(s.fixture_id, {
      id: s.id, snapshotAt: s.snapshot_at, horizon: s.horizon, lambdaHome: Number(s.lambda_home), lambdaAway: Number(s.lambda_away),
      matrix: matrix(s.score_matrix), inputHash: '', modelVersion: '', x12: null, selection: null, inputs: {},
    })
  }
  const snapIds = [...out.values()].map((s) => s.id)
  if (snapIds.length) {
    const { data: probs } = await sb.from('market_outcome_probabilities').select('snapshot_id,outcome_key,probability').eq('market_id', '1x2').in('snapshot_id', snapIds)
    const bySnap = new Map<string, X12>()
    for (const p of probs ?? []) {
      const x = bySnap.get(p.snapshot_id) ?? { home: 0, draw: 0, away: 0 }
      x[p.outcome_key as keyof X12] = Number(p.probability)
      bySnap.set(p.snapshot_id, x)
    }
    for (const s of out.values()) s.x12 = bySnap.get(s.id) ?? null
    if ((await viewer()).admin) {
      const { data: tech } = await (await adminDb()).from('prediction_snapshots').select('id,inputs,input_hash,model_version:model_versions(version)').in('id', snapIds)
      const byId = new Map((tech ?? []).map((t: Row) => [t.id, t]))
      for (const s of out.values()) {
        const t = byId.get(s.id) as Row
        if (!t) continue
        s.inputs = t.inputs ?? {}
        s.inputHash = t.input_hash
        s.modelVersion = (one(t.model_version) as Row)?.version ?? ''
        s.selection = (t.inputs ?? {}).selection ?? null
      }
    }
  }
  return out
}

let marketNames: Map<string, MarketDefVM> | null = null
export async function marketDefinitions(): Promise<Map<string, MarketDefVM>> {
  if (marketNames) return marketNames
  const sb = await createClient()
  const { data } = await sb.from('market_definitions').select('id,name,category,required_data,settlement_verified')
  marketNames = new Map((data ?? []).map((d: Row) => [d.id, { id: d.id, name: d.name, category: d.category, requiredData: d.required_data ?? [], settlementVerified: d.settlement_verified }]))
  return marketNames
}

/** Picks per snapshot. Members get the plain-language explanation; admins get the technical one (method, calibration, backtest). */
async function picksFor(snapIds: string[]): Promise<Map<string, PickVM[]>> {
  const out = new Map<string, PickVM[]>()
  if (!snapIds.length) return out
  const sb = await createClient()
  const defs = await marketDefinitions()
  const { data } = await sb.from('smart_picks').select(PICK_COLS).in('snapshot_id', snapIds).order('rank')
  const tech = new Map<string, Row>()
  if ((await viewer()).admin && data?.length) {
    const { data: t } = await (await adminDb()).from('smart_picks').select('id,score,reasons').in('id', data.map((p: Row) => p.id))
    for (const r of t ?? []) tech.set(r.id, r)
  }
  for (const p of data ?? []) {
    const pub = (p.public_reasons ?? {}) as Row
    const t = tech.get(p.id)
    const tr = (t?.reasons ?? {}) as Row
    const def = defs.get(p.market_id)
    const list = out.get(p.snapshot_id) ?? []
    const interval = (pub.interval ?? tr.interval ?? null) as number[] | null
    list.push({
      id: p.id, rank: p.rank, market: p.market_id, marketName: def?.name ?? p.market_id, category: def?.category ?? 'other', outcome: p.outcome_key,
      label: pub.label ?? tr.label ?? '', p: Number(p.probability), reliability: Number(p.reliability), confidence: p.confidence, lift: Number(p.lift),
      score: t ? Number(t.score) : 0, interval: interval ? (interval.map(Number) as [number, number]) : null, reasons: t ? (tr.reasons ?? []) : (pub.reasons ?? []),
      result: (one(p.outcome) as Row)?.result ?? null,
    })
    out.set(p.snapshot_id, list)
  }
  return out
}

/** Picks published before the member-safe explanations existed have no stored label: build it from the market and teams. */
function labelPicks(f: FixtureVM) {
  for (const p of f.picks ?? []) if (!p.label) p.label = outcomeLabel(p.market, p.outcome, f.home.short, f.away.short)
}

export async function getFixtures(opts: { from: string; to: string; competition?: string; withPicks?: boolean; limit?: number }): Promise<FixtureVM[]> {
  const sb = await createClient()
  let q = sb.from('fixtures').select(FIXTURE_COLS).gte('kickoff_at', opts.from).lt('kickoff_at', opts.to).order('kickoff_at').limit(opts.limit ?? 400)
  q = opts.competition ? q.eq('season.competition.code', opts.competition) : q.eq('season.competition.is_active', true)
  const { data, error } = await q
  if (error) throw new Error(error.message)
  const fx = (data ?? []).map(fixture)
  const snaps = await snapshotsFor(fx.map((f) => f.id))
  fx.forEach((f) => (f.snapshot = snaps.get(f.id)))
  if (opts.withPicks) {
    const picks = await picksFor([...snaps.values()].map((s) => s.id))
    fx.forEach((f) => {
      f.picks = f.snapshot ? (picks.get(f.snapshot.id) ?? []) : []
      labelPicks(f)
    })
  }
  return fx
}

export async function getFixture(id: number): Promise<(FixtureVM & { outcomes: OutcomeVM[]; inventory: Row[] }) | null> {
  const sb = await createClient()
  const { data } = await sb.from('fixtures').select(FIXTURE_COLS).eq('id', id).maybeSingle()
  if (!data) return null
  const f = fixture(data)
  const snaps = await snapshotsFor([id])
  f.snapshot = snaps.get(id)
  const admin = (await viewer()).admin
  let outcomes: OutcomeVM[] = []
  if (f.snapshot) {
    f.picks = (await picksFor([f.snapshot.id])).get(f.snapshot.id) ?? []
    labelPicks(f)
    const { data: probs } = await sb.from('market_outcome_probabilities').select('market_id,outcome_key,probability,base_rate,status').eq('snapshot_id', f.snapshot.id)
    const tech = new Map<string, Row>()
    if (admin) {
      const { data: t } = await (await adminDb()).from('market_outcome_probabilities').select('market_id,outcome_key,reliability,completeness,breakdown').eq('snapshot_id', f.snapshot.id)
      for (const r of t ?? []) tech.set(`${r.market_id}|${r.outcome_key}`, r)
    }
    outcomes = (probs ?? []).map((p: Row) => {
      const t = tech.get(`${p.market_id}|${p.outcome_key}`)
      return {
        market: p.market_id, outcome: p.outcome_key, label: outcomeLabel(p.market_id, p.outcome_key, f.home.short, f.away.short), p: Number(p.probability),
        base: p.base_rate != null ? Number(p.base_rate) : null, reliability: t?.reliability ?? null, completeness: t?.completeness ?? null, status: p.status, reason: t?.breakdown?.reason ?? null,
      }
    })
  }
  const inventory = admin ? ((await sb.from('fixture_data_inventory').select('data_type,available,completeness,source,as_of').eq('fixture_id', id)).data ?? []) : []
  return { ...f, outcomes, inventory }
}

export async function getTeamResults(teamId: number, before: string, limit = 6): Promise<FixtureVM[]> {
  const sb = await createClient()
  const { data } = await sb.from('fixtures').select(FIXTURE_COLS).or(`home_team_id.eq.${teamId},away_team_id.eq.${teamId}`).lt('kickoff_at', before).in('status', ['FT', 'AET', 'PEN', 'AWARDED']).order('kickoff_at', { ascending: false }).limit(limit)
  return (data ?? []).map(fixture)
}

export async function getHeadToHead(a: number, b: number, limit = 8): Promise<FixtureVM[]> {
  const sb = await createClient()
  const { data } = await sb.from('fixtures').select(FIXTURE_COLS)
    .or(`and(home_team_id.eq.${a},away_team_id.eq.${b}),and(home_team_id.eq.${b},away_team_id.eq.${a})`)
    .in('status', ['FT', 'AET', 'PEN', 'AWARDED']).order('kickoff_at', { ascending: false }).limit(limit)
  return (data ?? []).map(fixture)
}

export async function getMarketStatuses(competitionId: number): Promise<Map<string, MarketStatusVM>> {
  const sb = await createClient()
  const { data } = await sb.from('market_competition_status').select('market_id,status,reason,oos_n,log_loss,ece').eq('competition_id', competitionId)
  return new Map((data ?? []).map((r: Row) => [r.market_id, { market: r.market_id, status: r.status, reason: r.reason, n: r.oos_n, logLoss: r.log_loss, ece: r.ece }]))
}

export async function getGates(): Promise<GateVM[]> {
  const sb = await createClient()
  const { data } = await sb.from('outcome_gates').select('market_id,outcome_key,label,status,reason,n,log_loss,base_log_loss,ece,passes_in_row,competition:competitions(code)').order('market_id')
  return (data ?? []).map((g: Row) => ({
    market: g.market_id, outcome: g.outcome_key, label: g.label, competition: (one(g.competition) as Row)?.code ?? '', status: g.status, reason: g.reason, n: g.n,
    logLoss: g.log_loss != null ? Number(g.log_loss) : null, baseLogLoss: g.base_log_loss != null ? Number(g.base_log_loss) : null, ece: g.ece != null ? Number(g.ece) : null, passesInRow: g.passes_in_row,
  }))
}

export async function getBacktestRuns(): Promise<Row[]> {
  const sb = await createClient()
  const { data } = await sb.from('backtest_runs').select('id,config,split,metrics,finished_at').order('finished_at', { ascending: false }).limit(20)
  const seen = new Set<string>()
  return (data ?? []).filter((r: Row) => {
    const c = r.config?.competition
    if (!c || seen.has(c)) return false
    seen.add(c)
    return true
  })
}

export async function getCompetitions(): Promise<(CompetitionVM & { season: string | null; fixtures: number; results: number })[]> {
  const sb = await createClient()
  const { data } = await sb.from('competitions').select('id,code,name,country,type,is_active,seasons(id,label,is_current)').eq('is_active', true).order('id')
  const out = []
  for (const c of data ?? []) {
    const cur = (c.seasons ?? []).find((s: Row) => s.is_current)
    let fixtures = 0, results = 0
    if (cur) {
      const { count } = await sb.from('fixtures').select('id', { count: 'exact', head: true }).eq('season_id', cur.id)
      const { count: rc } = await sb.from('fixtures').select('id', { count: 'exact', head: true }).eq('season_id', cur.id).in('status', ['FT', 'AET', 'PEN'])
      fixtures = count ?? 0
      results = rc ?? 0
    }
    out.push({ ...competition(c), season: cur?.label ?? null, fixtures, results })
  }
  return out
}

export type StandingRow = { team: TeamVM; p: number; w: number; d: number; l: number; gf: number; ga: number; pts: number; form: ('W' | 'D' | 'L')[] }

/** Standings computed from stored final results (never fabricated). */
export async function getStandings(code: string): Promise<{ competition: CompetitionVM | null; season: string | null; rows: StandingRow[]; upcoming: FixtureVM[] }> {
  const sb = await createClient()
  const { data: comp } = await sb.from('competitions').select('id,code,name,country,type,seasons(id,label,is_current)').eq('code', code).maybeSingle()
  if (!comp) return { competition: null, season: null, rows: [], upcoming: [] }
  const cur = (comp.seasons ?? []).find((s: Row) => s.is_current)
  if (!cur) return { competition: competition(comp), season: null, rows: [], upcoming: [] }
  const { data } = await sb.from('fixtures').select(FIXTURE_COLS).eq('season_id', cur.id).order('kickoff_at').limit(1000)
  const fx = (data ?? []).map(fixture)
  const table = new Map<number, StandingRow>()
  const row = (t: TeamVM) => table.get(t.id) ?? (table.set(t.id, { team: t, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0, form: [] }), table.get(t.id)!)
  for (const f of fx) {
    row(f.home); row(f.away)
    if (!f.final || !f.score) continue
    const [h, a] = f.score
    const H = row(f.home), A = row(f.away)
    H.p++; A.p++; H.gf += h; H.ga += a; A.gf += a; A.ga += h
    if (h > a) { H.w++; A.l++; H.pts += 3; H.form.push('W'); A.form.push('L') }
    else if (h < a) { A.w++; H.l++; A.pts += 3; H.form.push('L'); A.form.push('W') }
    else { H.d++; A.d++; H.pts++; A.pts++; H.form.push('D'); A.form.push('D') }
  }
  const rows = [...table.values()].map((r) => ({ ...r, form: r.form.slice(-5) })).sort((x, y) => y.pts - x.pts || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf)
  const now = new Date().toISOString()
  return { competition: competition(comp), season: cur.label, rows, upcoming: fx.filter((f) => f.kickoff >= now).slice(0, 12) }
}

export async function getTeam(id: number) {
  const sb = await createClient()
  const { data } = await sb.from('teams').select(`${TEAM_COLS},country,is_national`).eq('id', id).maybeSingle()
  if (!data) return null
  const { data: fx } = await sb.from('fixtures').select(FIXTURE_COLS).or(`home_team_id.eq.${id},away_team_id.eq.${id}`).order('kickoff_at', { ascending: false }).limit(60)
  const fixtures = (fx ?? []).map(fixture)
  const badge = one(data.badge) as Row
  return { team: team(data), badge, fixtures }
}

export async function getProvidersStatus() {
  const sb = await createClient()
  const [{ data: providers }, { data: jobs }] = await Promise.all([
    sb.from('data_providers').select('id,name,kind,licence,attribution_text,reliability_weight,daily_budget,minute_budget,is_enabled').order('reliability_weight', { ascending: false }),
    sb.from('scheduled_sync_jobs').select('job,cron,runner,last_run_at,last_status,is_enabled').order('job'),
  ])
  const { data: logs } = await sb.from('provider_sync_logs').select('provider_id,job,endpoint,status_code,rows_upserted,quota_remaining,error,started_at').order('started_at', { ascending: false }).limit(40)
  return { providers: providers ?? [], jobs: jobs ?? [], logs: logs ?? [] }
}

/** Track record: only each match's official picks, i.e. those from its latest snapshot (earlier previews are superseded, not counted). */
export async function getHistory(limit = 200) {
  const sb = await createClient()
  const defs = await marketDefinitions()
  const { data } = await sb.from('smart_picks')
    .select(`id,snapshot_id,rank,market_id,outcome_key,probability,confidence,published_at,public_reasons,outcome:pick_outcomes(result,settled_at),fixture:fixtures(${FIXTURE_COLS})`)
    .order('published_at', { ascending: false }).limit(limit * 3)
  const rows = data ?? []
  const fixtureIds = [...new Set(rows.map((p: Row) => p.fixture?.id).filter(Boolean))]
  const latest = new Map<number, string>()
  if (fixtureIds.length) {
    const { data: snaps } = await sb.from('prediction_snapshots').select('id,fixture_id,snapshot_at').in('fixture_id', fixtureIds).order('snapshot_at', { ascending: false })
    for (const s of snaps ?? []) if (!latest.has(s.fixture_id)) latest.set(s.fixture_id, s.id)
  }
  return rows
    .filter((p: Row) => latest.get(p.fixture?.id) === p.snapshot_id)
    .slice(0, limit)
    .map((p: Row) => ({
      id: p.id, rank: p.rank, market: defs.get(p.market_id)?.name ?? p.market_id, label: p.public_reasons?.label ?? outcomeLabel(p.market_id, p.outcome_key, fixture(p.fixture).home.short, fixture(p.fixture).away.short), p: Number(p.probability), confidence: p.confidence,
      publishedAt: p.published_at, result: (one(p.outcome) as Row)?.result ?? null, fixture: fixture(p.fixture),
    }))
}

export async function getSavedIds(): Promise<Set<number>> {
  const sb = await createClient()
  const { data } = await sb.from('saved_matches').select('fixture_id')
  return new Set((data ?? []).map((r: Row) => r.fixture_id))
}

export async function getPreferences() {
  const sb = await createClient()
  const { data } = await sb.from('user_preferences').select('*').maybeSingle()
  return data as Row | null
}

/** Sidebar / top bar summary: unread count, live matches, pipeline freshness (scheduled_sync_jobs is readable by members). */
export async function getShellInfo() {
  const sb = await createClient()
  const [{ count: unread }, { count: live }, { data: jobs }, { count: myPicks }] = await Promise.all([
    sb.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null),
    sb.from('fixtures').select('id', { count: 'exact', head: true }).in('status', ['LIVE', 'HT']),
    sb.from('scheduled_sync_jobs').select('job,last_run_at,last_status,is_enabled').eq('is_enabled', true),
    sb.from('user_picks').select('id,fixture:fixtures!inner(status)', { count: 'exact', head: true }).in('fixture.status', ['SCHEDULED', 'TIMED', 'LIVE', 'HT', 'POSTPONED']),
  ])
  const ran = (jobs ?? []).filter((j: Row) => j.last_run_at)
  const lastSync = (jobs ?? []).find((j: Row) => j.job === 'sync_current')?.last_run_at ?? null
  return { unread: unread ?? 0, live: live ?? 0, myPicks: myPicks ?? 0, lastSync, sourcesOk: ran.filter((j: Row) => j.last_status === 'success').length, sourcesTotal: ran.length }
}

export async function getSavedFixtures(): Promise<FixtureVM[]> {
  const sb = await createClient()
  const { data: saved } = await sb.from('saved_matches').select('fixture_id,created_at').order('created_at', { ascending: false }).limit(200)
  const ids = (saved ?? []).map((r: Row) => r.fixture_id)
  if (!ids.length) return []
  const { data } = await sb.from('fixtures').select(FIXTURE_COLS).in('id', ids).order('kickoff_at')
  const fx = (data ?? []).map(fixture)
  const snaps = await snapshotsFor(fx.map((f) => f.id))
  const picks = await picksFor([...snaps.values()].map((s) => s.id))
  fx.forEach((f) => {
    f.snapshot = snaps.get(f.id)
    f.picks = f.snapshot ? (picks.get(f.snapshot.id) ?? []) : []
  })
  return fx
}

export async function getNotifications(limit = 100) {
  const sb = await createClient()
  const { data } = await sb.from('notifications').select('id,category,title,body,fixture_id,read_at,created_at').order('created_at', { ascending: false }).limit(limit)
  return (data ?? []) as { id: number; category: string; title: string; body: string; fixture_id: number | null; read_at: string | null; created_at: string }[]
}

export async function searchAll(q: string) {
  const sb = await createClient()
  const term = q.replace(/[%_,()]/g, ' ').trim().slice(0, 60)
  if (term.length < 2) return { teams: [] as TeamVM[], competitions: [] as CompetitionVM[] }
  const [{ data: teams }, { data: comps }] = await Promise.all([
    sb.from('teams').select(TEAM_COLS).or(`name.ilike.%${term}%,short_name.ilike.%${term}%,tla.ilike.${term}`).order('name').limit(30),
    sb.from('competitions').select('id,code,name,country,type').or(`name.ilike.%${term}%,code.ilike.${term}`).limit(10),
  ])
  return { teams: (teams ?? []).map(team), competitions: (comps ?? []).map(competition) }
}

/** Admin overview (RLS limits these reads to admins). */
export async function getAdminOverview() {
  const sb = await createClient()
  const [{ data: flags }, { data: settings }, { data: audit }, { count: conflicts }, { data: quality }] = await Promise.all([
    sb.from('feature_flags').select('key,enabled,description').order('key'),
    sb.from('app_settings').select('key,value,updated_at'),
    sb.from('audit_logs').select('id,actor,action,entity,entity_id,created_at').order('created_at', { ascending: false }).limit(25),
    sb.from('data_conflicts').select('id', { count: 'exact', head: true }).eq('status', 'open'),
    sb.from('data_conflicts').select('id,fixture_id,field,values,status,created_at').order('created_at', { ascending: false }).limit(15),
  ])
  return { flags: flags ?? [], settings: settings ?? [], audit: audit ?? [], openConflicts: conflicts ?? 0, conflicts: quality ?? [] }
}

/** False when the Supabase project has no AIDICT tables yet (schema not applied). */
export async function schemaReady(): Promise<boolean> {
  const sb = await createClient()
  const { error } = await sb.from('sports').select('id').limit(1)
  return !error || (error.code !== 'PGRST205' && error.code !== '42P01')
}

/** The signed-in member's own access. Sends the one-time "1 day left" reminder when the period is about to end. */
export async function getMyAccess(): Promise<Access> {
  const v = await viewer()
  if (!v.user) return accessFrom(null, false)
  const sb = await createClient()
  const { data } = await sb.from('user_access').select('plan,access_until,reminded_at').eq('user_id', v.user.id).maybeSingle()
  const a = accessFrom(data as Row, v.admin)
  if (!v.admin && a.active && a.msLeft != null && a.msLeft < 86_400_000 && data && !(data as Row).reminded_at) {
    const db = createServiceClient()
    const { count } = await db.from('user_access').update({ reminded_at: new Date().toISOString() }, { count: 'exact' }).eq('user_id', v.user.id).is('reminded_at', null)
    if (count) after(() => dispatchPendingPush(1))
    if (count) await db.from('notifications').insert({ user_id: v.user.id, category: 'system', title: 'Your access ends soon', body: `Your ${a.plan === 'trial' ? 'free trial' : 'access'} ends in less than a day. Contact the AIDICT owner to continue.` })
  }
  return a
}

/* ───────────── My Picks ───────────── */
export type MyPickOption = { outcome: string; label: string; p: number | null }
export type MyPick = {
  id: string; fixture: FixtureVM; market: string; marketName: string; outcome: string; label: string; probability: number | null
  addedAt: string; updatedAt: string; ended: boolean; result: PickResult | null; options: MyPickOption[]
}
const ENDED = new Set(['FT', 'AET', 'PEN', 'AWARDED', 'CANCELLED'])

/** The signed-in member's picks with match details, results after full time and the options for changing a selection. */
export async function getMyPicks(): Promise<MyPick[]> {
  const sb = await createClient()
  const defs = await marketDefinitions()
  const { data } = await sb.from('user_picks').select(`id,fixture_id,market_id,outcome_key,label,probability,added_at,updated_at,fixture:fixtures(${FIXTURE_COLS})`).order('added_at', { ascending: false }).limit(500)
  const rows = (data ?? []).filter((r: Row) => r.fixture)
  const fids = [...new Set(rows.map((r: Row) => r.fixture_id as number))]
  const endedIds = rows.filter((r: Row) => ENDED.has(r.fixture.status)).map((r: Row) => r.fixture_id as number)
  const openIds = fids.filter((id) => !endedIds.includes(id))
  // Settlement facts for finished matches: corners and goal order.
  const corners = new Map<number, Map<number, number>>()
  const seqs = new Map<number, string>()
  if (endedIds.length) {
    const [{ data: st }, { data: goals }] = await Promise.all([
      sb.from('match_statistics').select('fixture_id,team_id,value').eq('stat_key', 'corners').in('fixture_id', endedIds),
      sb.from('goal_events').select('fixture_id,team_id,minute,stoppage,id').in('fixture_id', endedIds).order('minute').order('stoppage', { nullsFirst: true }).order('id'),
    ])
    for (const s of st ?? []) corners.set(s.fixture_id, (corners.get(s.fixture_id) ?? new Map()).set(s.team_id, Number(s.value)))
    const homeOf = new Map(rows.map((r: Row) => [r.fixture_id, r.fixture.home.id]))
    for (const g of goals ?? []) seqs.set(g.fixture_id, (seqs.get(g.fixture_id) ?? '') + (g.team_id === homeOf.get(g.fixture_id) ? 'H' : 'A'))
  }
  // Edit options for open matches: latest prediction per match.
  const snaps = await snapshotsFor(openIds)
  const optionRows = new Map<string, MyPickOption[]>()
  const snapIds = [...snaps.values()].map((s) => s.id)
  if (snapIds.length) {
    const markets = [...new Set(rows.map((r: Row) => r.market_id as string))].filter((m) => m !== 'correct-score')
    const { data: probs } = markets.length ? await sb.from('market_outcome_probabilities').select('snapshot_id,market_id,outcome_key,probability').in('snapshot_id', snapIds).in('market_id', markets) : { data: [] }
    const fixtureOfSnap = new Map([...snaps.entries()].map(([fid, s]) => [s.id, fid]))
    for (const p of probs ?? []) {
      const k = `${fixtureOfSnap.get(p.snapshot_id)}|${p.market_id}`
      optionRows.set(k, [...(optionRows.get(k) ?? []), { outcome: p.outcome_key, label: '', p: Number(p.probability) }])
    }
  }
  return rows.map((r: Row) => {
    const f = fixture(r.fixture)
    const ended = ENDED.has(f.status)
    const cm = corners.get(r.fixture_id)
    const facts = { ft: f.final && f.score ? f.score : null, corners: cm && cm.size === 2 ? [cm.get(f.home.id) ?? 0, cm.get(f.away.id) ?? 0] as [number, number] : null, seq: seqs.get(r.fixture_id) ?? null }
    let options: MyPickOption[] = []
    if (!ended) {
      if (r.market_id === 'correct-score') {
        const s = snaps.get(r.fixture_id)
        options = s ? topScores(s.matrix, 16).map((x) => ({ outcome: x.key, label: `Correct score ${x.h}–${x.a}`, p: null })) : []
      } else {
        options = (optionRows.get(`${r.fixture_id}|${r.market_id}`) ?? []).map((o) => ({ ...o, label: outcomeLabel(r.market_id, o.outcome, f.home.short, f.away.short) }))
      }
    }
    return {
      id: r.id, fixture: f, market: r.market_id, marketName: defs.get(r.market_id)?.name ?? r.market_id, outcome: r.outcome_key, label: r.label,
      probability: r.probability != null ? Number(r.probability) : null, addedAt: r.added_at, updatedAt: r.updated_at, ended,
      result: f.status === 'CANCELLED' ? 'void' : ended ? settlePick(r.market_id, r.outcome_key, facts) : null, options,
    }
  })
}

/** Which outcome the member has picked per match and market, for the add/remove buttons. */
export async function getMyPickKeys(fixtureIds: number[]): Promise<Record<string, string>> {
  if (!fixtureIds.length) return {}
  const sb = await createClient()
  const { data } = await sb.from('user_picks').select('fixture_id,market_id,outcome_key').in('fixture_id', fixtureIds)
  return Object.fromEntries((data ?? []).map((r: Row) => [`${r.fixture_id}|${r.market_id}`, r.outcome_key]))
}
