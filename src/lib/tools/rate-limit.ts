// How fast a backlog of LLM work can actually run. Four ceilings apply at once:
// requests per minute, input tokens per minute, output tokens per minute, and the
// number of calls you keep in flight (each takes `latency` seconds). The lowest one
// sets the pace. Little's law (in flight = rate × latency) turns a rate limit into
// the concurrency worth running: fewer workers leave the limit unused, more only
// earn 429s. A limit of 0 means "no limit".

export type RateInput = {
  jobs: number // items in the backlog (documents, tickets, cases)
  callsPerJob: number // model calls per item
  inputTokens: number // uncached input tokens per call
  cachedTokens: number // input tokens per call read from the prompt cache
  outputTokens: number // output tokens per call, including thinking
  latencySec: number // average seconds per call, start to last token
  rpm: number // requests per minute limit (0 = none)
  itpm: number // input tokens per minute limit (0 = none)
  otpm: number // output tokens per minute limit (0 = none)
  cacheCounts: boolean // do cache reads count toward the input-token limit?
  concurrency: number // calls you keep in flight at once
  headroomPct: number // 1-100: share of each limit you plan to use
  deadlineHours: number // when the backlog must be done (0 = no deadline)
}

export type Limiter = "requests" | "input tokens" | "output tokens" | "concurrency"

export type Ceiling = { limiter: Limiter; callsPerMin: number }

export type RateResult = {
  ceilings: Ceiling[] // every finite ceiling, lowest first
  binding: Limiter | null // null when nothing limits (all inputs zero)
  callsPerMin: number
  jobsPerHour: number
  hoursToClear: number // Infinity when callsPerMin is 0
  /** Calls in flight needed to reach the lowest rate limit (ignoring concurrency). */
  usefulConcurrency: number
  /** Requests/min, input and output tokens/min the run actually uses at that pace. */
  usage: { rpm: number; itpm: number; otpm: number }
  deadline: null | {
    met: boolean
    callsPerMinNeeded: number
    /** Raw limit (before headroom) each dimension would need; 0 when that limit is unset. */
    needed: { rpm: number; itpm: number; otpm: number; concurrency: number }
  }
}

const n = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0)

export function plan(i: RateInput): RateResult {
  const perJob = Math.max(1, Math.round(n(i.callsPerJob)) || 1)
  const calls = n(i.jobs) * perJob
  const counted = n(i.inputTokens) + (i.cacheCounts ? n(i.cachedTokens) : 0)
  const out = n(i.outputTokens)
  const lat = n(i.latencySec)
  const h = Math.min(100, Math.max(1, n(i.headroomPct) || 100)) / 100

  const candidates: Ceiling[] = []
  if (n(i.rpm)) candidates.push({ limiter: "requests", callsPerMin: n(i.rpm) * h })
  if (n(i.itpm) && counted) candidates.push({ limiter: "input tokens", callsPerMin: (n(i.itpm) * h) / counted })
  if (n(i.otpm) && out) candidates.push({ limiter: "output tokens", callsPerMin: (n(i.otpm) * h) / out })
  const rateLimit = candidates.length ? Math.min(...candidates.map((c) => c.callsPerMin)) : Infinity
  if (n(i.concurrency) && lat) candidates.push({ limiter: "concurrency", callsPerMin: (n(i.concurrency) * 60) / lat })
  const ceilings = [...candidates].sort((a, b) => a.callsPerMin - b.callsPerMin)

  const binding = ceilings[0]?.limiter ?? null
  const callsPerMin = ceilings[0]?.callsPerMin ?? 0
  const jobsPerHour = (callsPerMin * 60) / perJob
  const hoursToClear = callsPerMin > 0 ? calls / callsPerMin / 60 : calls > 0 ? Infinity : 0
  const usefulConcurrency = Number.isFinite(rateLimit) && lat ? Math.ceil((rateLimit * lat) / 60) : 0

  let deadline: RateResult["deadline"] = null
  if (n(i.deadlineHours)) {
    const need = calls / (n(i.deadlineHours) * 60)
    deadline = {
      met: callsPerMin >= need - 1e-9,
      callsPerMinNeeded: need,
      needed: {
        rpm: n(i.rpm) ? need / h : 0,
        itpm: n(i.itpm) && counted ? (need * counted) / h : 0,
        otpm: n(i.otpm) && out ? (need * out) / h : 0,
        concurrency: lat ? Math.ceil((need * lat) / 60) : 0,
      },
    }
  }

  return {
    ceilings,
    binding,
    callsPerMin,
    jobsPerHour,
    hoursToClear,
    usefulConcurrency,
    usage: { rpm: callsPerMin, itpm: callsPerMin * counted, otpm: callsPerMin * out },
    deadline,
  }
}

// Illustrative limits only: every organisation's are different. Read yours from
// your provider's console before trusting the answer.
export const DEFAULT_RATE: RateInput = {
  jobs: 40000,
  callsPerJob: 3,
  inputTokens: 6000,
  cachedTokens: 8000,
  outputTokens: 900,
  latencySec: 12,
  rpm: 4000,
  itpm: 2_000_000,
  otpm: 400_000,
  cacheCounts: false,
  concurrency: 50,
  headroomPct: 80,
  deadlineHours: 48,
}
