"use client"
import { useMemo } from "react"
import { useUrlState } from "./useUrlState"
import { DEFAULT_RATE, plan, type RateInput, type RateResult } from "@/lib/tools/rate-limit"
import { Check, NumberField, Stat, num } from "./fields"

const duration = (hours: number) => {
  if (!Number.isFinite(hours)) return "never"
  if (hours < 1) return `${num(hours * 60, 0)} min`
  if (hours < 48) return `${num(hours, 1)} h`
  return `${num(hours / 24, 1)} days`
}

function Bars({ r }: { r: RateResult }) {
  if (!r.ceilings.length) return null
  const max = Math.max(...r.ceilings.map((c) => c.callsPerMin))
  return (
    <div className="tl-scroll">
      <p className="label">calls per minute each ceiling allows</p>
      <table className="tl-table">
        <thead><tr><th scope="col">ceiling</th><th scope="col" className="num">calls / min</th><th scope="col" aria-hidden="true" /></tr></thead>
        <tbody>
          {r.ceilings.map((c, i) => (
            <tr key={c.limiter} className={i === 0 ? "is-selected" : undefined}>
              <td>{c.limiter}{i === 0 ? " (sets the pace)" : ""}</td>
              <td className="num">{num(c.callsPerMin, c.callsPerMin < 10 ? 1 : 0)}</td>
              <td style={{ width: "40%" }} aria-hidden="true">
                <span
                  style={{
                    display: "block", height: 6, borderRadius: 3,
                    width: `${Math.max(2, (c.callsPerMin / max) * 100)}%`,
                    background: i === 0 ? "hsl(var(--primary))" : "hsl(var(--muted-foreground) / 0.5)",
                  }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function RateLimitPlanner() {
  const [v, setV] = useUrlState<RateInput>("v", DEFAULT_RATE)
  const set = (k: keyof RateInput) => (n: number) => setV((s) => ({ ...s, [k]: n }))
  const r = useMemo(() => plan(v), [v])
  const d = r.deadline
  const verdict = r.binding === null
    ? "enter at least one limit or a concurrency"
    : d && !d.met
      ? `misses the ${num(v.deadlineHours)}-hour deadline: ${duration(r.hoursToClear)} at this pace`
      : `${duration(r.hoursToClear)} to clear, limited by ${r.binding}`
  return (
    <div className="tl-app">
      <form className="tl-form" onSubmit={(e) => e.preventDefault()} aria-label="Workload and limits">
        <fieldset className="tl-fieldset">
          <legend>the workload</legend>
          <div className="tl-row">
            <NumberField id="rl-jobs" label="Items in the backlog" value={v.jobs} onChange={set("jobs")} step={1000} hint="documents, tickets, cases" />
            <NumberField id="rl-calls" label="Model calls per item" value={v.callsPerJob} onChange={set("callsPerJob")} min={1} />
            <NumberField id="rl-in" label="Uncached input per call (tokens)" value={v.inputTokens} onChange={set("inputTokens")} step={500} />
            <NumberField id="rl-cached" label="Cached input per call (tokens)" value={v.cachedTokens} onChange={set("cachedTokens")} step={500} hint="system prompt, policy, tool definitions" />
            <NumberField id="rl-out" label="Output per call (tokens)" value={v.outputTokens} onChange={set("outputTokens")} step={100} hint="include thinking" />
            <NumberField id="rl-lat" label="Seconds per call" value={v.latencySec} onChange={set("latencySec")} step={1} hint="start to last token, measured" />
          </div>
        </fieldset>
        <fieldset className="tl-fieldset">
          <legend>your limits</legend>
          <div className="tl-row">
            <NumberField id="rl-rpm" label="Requests per minute" value={v.rpm} onChange={set("rpm")} step={100} hint="0 if none" />
            <NumberField id="rl-itpm" label="Input tokens per minute" value={v.itpm} onChange={set("itpm")} step={100000} hint="0 if none" />
            <NumberField id="rl-otpm" label="Output tokens per minute" value={v.otpm} onChange={set("otpm")} step={10000} hint="0 if none" />
            <NumberField id="rl-conc" label="Calls in flight at once" value={v.concurrency} onChange={set("concurrency")} hint="your worker pool; 0 if unbounded" />
            <NumberField id="rl-head" label="Share of each limit to use (%)" value={v.headroomPct} onChange={set("headroomPct")} min={1} max={100} hint="leave room for other traffic and bursts" />
            <NumberField id="rl-dead" label="Deadline (hours)" value={v.deadlineHours} onChange={set("deadlineHours")} hint="0 for none" />
          </div>
          <Check checked={v.cacheCounts} onChange={(c) => setV((s) => ({ ...s, cacheCounts: c }))} hint="off for current Claude models; check your provider's rate-limit docs">
            Cache reads count toward the input-token limit
          </Check>
        </fieldset>
      </form>
      <div className="tl-sticky">
        <section className="well tl-result" aria-label="Result">
          <p className="tl-verdict" aria-live="polite">{verdict}</p>
          <div className="tl-stats">
            <Stat label="time to clear the backlog" value={duration(r.hoursToClear)} signal />
            <Stat label="items per hour" value={num(r.jobsPerHour)} />
            <Stat label="calls per minute" value={num(r.callsPerMin, 0)} />
            <Stat label="calls in flight worth running" value={r.usefulConcurrency ? num(r.usefulConcurrency) : "no rate limit set"} />
            <Stat label="input tokens per minute used" value={num(r.usage.itpm)} />
            <Stat label="output tokens per minute used" value={num(r.usage.otpm)} />
          </div>
          <Bars r={r} />
          {d && !d.met && (
            <div className="tl-scroll">
              <p className="label">to finish in {num(v.deadlineHours)} hours you need</p>
              <table className="tl-table">
                <tbody>
                  {d.needed.rpm > 0 && <tr><td>requests per minute</td><td className="num">{num(d.needed.rpm)}</td></tr>}
                  {d.needed.itpm > 0 && <tr><td>input tokens per minute</td><td className="num">{num(d.needed.itpm)}</td></tr>}
                  {d.needed.otpm > 0 && <tr><td>output tokens per minute</td><td className="num">{num(d.needed.otpm)}</td></tr>}
                  {d.needed.concurrency > 0 && <tr><td>calls in flight</td><td className="num">{num(d.needed.concurrency)}</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          <p className="tl-note">
            Calls in flight = calls per minute × seconds per call ÷ 60 (Little&apos;s law). Below {r.usefulConcurrency ? num(r.usefulConcurrency) : "that"} workers you leave the rate limit unused; above it, extra workers only collect 429 errors. Limits are planned at {num(v.headroomPct)}% of their value. If the backlog can wait up to a day, the Batch API has its own, larger queue and halves the token price.
          </p>
        </section>
      </div>
    </div>
  )
}
