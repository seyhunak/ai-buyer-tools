// Which prompt-cache lifetime is cheapest for a cached prefix, given how often
// requests that share it arrive. Requests are modelled as a Poisson stream during
// active hours: the gap between two request starts is exponential, so a request
// misses the cache when the gap since the previous one is longer than the TTL,
// with probability e^(-rate × TTL). The first request of each active day always
// misses. A read refreshes the entry's timer on either TTL, and the lifetime runs
// from the start of each request, so gaps here are start-to-start.
//
// Strategies compared, per million prefix tokens at the model's input price:
//   none       every request pays the full input price
//   5-minute   a miss writes at 1.25×, a hit reads at the cache-read rate
//   1-hour     a miss writes at 2×, a hit reads at the cache-read rate
//   keep-alive 5-minute TTL plus a max_tokens: 0 request every `pingMinutes`
//              while idle between requests; each ping bills one cache read
import { modelById, type ModelPrice } from "./pricing"

export const ONE_HOUR_WRITE_MULTIPLIER = 2 // × base input price
export const MIN_CACHEABLE_TOKENS = 512 // current Claude models; older ones need 1,024–4,096

export type CacheTtlInput = {
  prefixTokens: number // the identical prefix: system prompt, tools, reference documents
  requestsPerHour: number // requests sharing that prefix, during active hours
  activeHours: number // hours a day traffic arrives
  daysPerMonth: number
  pingMinutes: number // keep-alive interval, under 5 minutes
  keepAlive: boolean // consider the keep-alive strategy (it needs a scheduler)
  steady: boolean // evenly spaced requests instead of random (Poisson) arrivals
}

export type Strategy = "none" | "5-minute" | "1-hour" | "keep-alive"

export type StrategyResult = {
  strategy: Strategy
  hitRate: number // share of requests read from the cache
  writesPerDay: number
  pingsPerDay: number
  monthly: number // USD for the prefix tokens only
  perRequest: number // USD
}

export type CacheTtlResult = {
  cacheable: boolean
  requestsPerDay: number
  strategies: StrategyResult[] // in the order above
  best: StrategyResult
  savingVsNone: number // monthly USD, best against none
  /** Cheapest strategy at a range of request rates, for the sensitivity table. */
  sweep: { requestsPerHour: number; best: Strategy; monthly: number }[]
}

const n = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0)

function strategies(m: ModelPrice, i: CacheTtlInput): StrategyResult[] {
  const P = n(i.prefixTokens) / 1e6
  const N = n(i.requestsPerHour) * n(i.activeHours) // requests per day
  const days = n(i.daysPerMonth)
  const perMin = n(i.requestsPerHour) / 60
  const gaps = Math.max(0, N - 1)
  const write5 = m.cacheWrite
  const write1h = m.input * ONE_HOUR_WRITE_MULTIPLIER
  const read = m.cacheRead

  const gap = perMin > 0 ? 1 / perMin : Infinity // minutes between steady requests
  const missShare = (minutes: number) => (i.steady ? (gap > minutes ? 1 : 0) : Math.exp(-perMin * minutes))

  const ttl = (minutes: number, write: number, strategy: Strategy): StrategyResult => {
    const writes = N > 0 ? 1 + gaps * missShare(minutes) : 0
    const daily = P * (writes * write + (N - writes) * read)
    return { strategy, hitRate: N ? (N - writes) / N : 0, writesPerDay: writes, pingsPerDay: 0, monthly: daily * days, perRequest: N ? daily / N : 0 }
  }

  // Keep-alive: within an idle gap g, pings fire at p, 2p, … while g > kp.
  // For exponential gaps, E[floor(g / p)] = q / (1 − q) with q = e^(−rate × p).
  const p = Math.min(4.9, Math.max(0.5, n(i.pingMinutes) || 4.5))
  const q = Math.exp(-perMin * p)
  const perGap = i.steady ? Math.max(0, Math.ceil(gap / p) - 1) : q / (1 - q)
  const pings = perMin > 0 ? gaps * perGap : 0
  const kaWrites = N > 0 ? 1 : 0
  const kaDaily = P * (kaWrites * write5 + (N - kaWrites) * read + pings * read)

  return [
    { strategy: "none", hitRate: 0, writesPerDay: 0, pingsPerDay: 0, monthly: P * N * m.input * days, perRequest: P * m.input },
    ttl(5, write5, "5-minute"),
    ttl(60, write1h, "1-hour"),
    { strategy: "keep-alive", hitRate: N ? (N - kaWrites) / N : 0, writesPerDay: kaWrites, pingsPerDay: pings, monthly: kaDaily * days, perRequest: N ? kaDaily / N : 0 },
  ]
}

const cheapest = (rs: StrategyResult[]) => rs.reduce((a, b) => (b.monthly < a.monthly - 1e-12 ? b : a))

export const SWEEP_RATES = [0.5, 1, 2, 4, 6, 12, 30, 60, 240]

export function compareTtl(modelId: string, i: CacheTtlInput): CacheTtlResult {
  const m = modelById(modelId) ?? modelById("claude-sonnet-5-5")!
  const cacheable = n(i.prefixTokens) >= MIN_CACHEABLE_TOKENS
  const all = strategies(m, i)
  const allowed = (rs: StrategyResult[]) => (cacheable ? rs.filter((r) => i.keepAlive || r.strategy !== "keep-alive") : rs.slice(0, 1))
  const best = cheapest(allowed(all))
  const sweep = SWEEP_RATES.map((rate) => {
    const b = cheapest(allowed(strategies(m, { ...i, requestsPerHour: rate })))
    return { requestsPerHour: rate, best: b.strategy, monthly: b.monthly }
  })
  return {
    cacheable,
    requestsPerDay: n(i.requestsPerHour) * n(i.activeHours),
    strategies: all,
    best,
    savingVsNone: all[0].monthly - best.monthly,
    sweep,
  }
}

export const DEFAULT_CACHE_TTL: CacheTtlInput = {
  prefixTokens: 20000,
  requestsPerHour: 6,
  activeHours: 10,
  daysPerMonth: 22,
  pingMinutes: 4.5,
  keepAlive: false,
  steady: false,
}
