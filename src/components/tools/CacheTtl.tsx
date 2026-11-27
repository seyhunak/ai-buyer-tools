"use client"
import { useMemo } from "react"
import { useUrlState } from "./useUrlState"
import { MODELS, PRICES_CHECKED } from "@/lib/tools/pricing"
import { DEFAULT_CACHE_TTL, MIN_CACHEABLE_TOKENS, compareTtl, type CacheTtlInput, type Strategy } from "@/lib/tools/cache-ttl"
import { Check, NumberField, Stat, num, pct, usd } from "./fields"

const LABEL: Record<Strategy, string> = {
  none: "no caching",
  "5-minute": "5-minute cache",
  "1-hour": "1-hour cache",
  "keep-alive": "5-minute cache + keep-alive",
}

const money = (n: number) => usd(n, n < 10 ? 2 : 0)

export default function CacheTtl() {
  const [modelId, setModelId] = useUrlState("model", "claude-sonnet-5-5")
  const [v, setV] = useUrlState<CacheTtlInput>("v", DEFAULT_CACHE_TTL)
  const set = (k: keyof CacheTtlInput) => (n: number) => setV((s) => ({ ...s, [k]: n }))
  const r = useMemo(() => compareTtl(modelId, v), [modelId, v])
  const shown = r.strategies.filter((s) => v.keepAlive || s.strategy !== "keep-alive")
  const none = r.strategies[0]
  const verdict = !r.cacheable
    ? `a ${num(v.prefixTokens)}-token prefix is below the ${num(MIN_CACHEABLE_TOKENS)}-token minimum and won't cache`
    : r.best.strategy === "none"
      ? "at this rate caching costs more than it saves"
      : `${LABEL[r.best.strategy]}: ${money(r.best.monthly)} a month for the prefix, ${money(r.savingVsNone)} less than no caching`

  return (
    <div className="tl-app">
      <form className="tl-form" onSubmit={(e) => e.preventDefault()} aria-label="Cached prefix and traffic">
        <fieldset className="tl-fieldset">
          <legend>the cached prefix</legend>
          <div className="tl-row">
            <label className="tl-field" htmlFor="ct-model">
              <span>Model</span>
              <select id="ct-model" className="tl-select" value={modelId} onChange={(e) => setModelId(e.target.value)}>
                {MODELS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
            <NumberField id="ct-prefix" label="Prefix tokens" value={v.prefixTokens} onChange={set("prefixTokens")} step={1000} hint="system prompt, tool definitions, reference documents" />
          </div>
        </fieldset>
        <fieldset className="tl-fieldset">
          <legend>the traffic</legend>
          <div className="tl-row">
            <NumberField id="ct-rate" label="Requests per hour sharing the prefix" value={v.requestsPerHour} onChange={set("requestsPerHour")} step={1} hint="during active hours" />
            <NumberField id="ct-hours" label="Active hours a day" value={v.activeHours} onChange={set("activeHours")} max={24} />
            <NumberField id="ct-days" label="Active days a month" value={v.daysPerMonth} onChange={set("daysPerMonth")} max={31} />
          </div>
          <Check checked={v.steady} onChange={(c) => setV((s) => ({ ...s, steady: c }))} hint="off: requests arrive at random, like users and inboxes; on: a scheduler sends them at even intervals">
            Requests arrive at even intervals
          </Check>
          <Check checked={v.keepAlive} onChange={(c) => setV((s) => ({ ...s, keepAlive: c }))} hint="a max_tokens: 0 request while idle refreshes the 5-minute entry for the price of a cache read">
            Consider a keep-alive ping
          </Check>
          {v.keepAlive && (
            <div className="tl-row">
              <NumberField id="ct-ping" label="Ping every (minutes)" value={v.pingMinutes} onChange={set("pingMinutes")} min={0.5} max={4.9} step={0.5} hint="under 5; leave room for slow requests" />
            </div>
          )}
        </fieldset>
      </form>
      <div className="tl-sticky">
        <section className="well tl-result" aria-label="Result">
          <p className="tl-verdict" aria-live="polite">{verdict}</p>
          <div className="tl-stats">
            <Stat label="cheapest option" value={LABEL[r.best.strategy]} signal />
            <Stat label="prefix cost a month" value={money(r.best.monthly)} />
            <Stat label="cache hit rate" value={pct(r.best.hitRate)} />
            <Stat label="requests a day" value={num(r.requestsPerDay)} />
          </div>
          <div className="tl-scroll">
            <table className="tl-table">
              <thead><tr><th scope="col">option</th><th scope="col" className="num">hit rate</th><th scope="col" className="num">writes / day</th><th scope="col" className="num">per month</th><th scope="col" className="num">vs none</th></tr></thead>
              <tbody>
                {shown.map((s) => (
                  <tr key={s.strategy} className={s.strategy === r.best.strategy ? "is-selected" : undefined}>
                    <td>{LABEL[s.strategy]}{s.pingsPerDay > 0 ? ` (${num(s.pingsPerDay)} pings a day)` : ""}</td>
                    <td className="num">{s.strategy === "none" ? "–" : pct(s.hitRate)}</td>
                    <td className="num">{s.strategy === "none" ? "–" : num(s.writesPerDay, 1)}</td>
                    <td className="num">{money(s.monthly)}</td>
                    <td className="num">{s.strategy === "none" ? "–" : `${s.monthly <= none.monthly ? "−" : "+"}${money(Math.abs(none.monthly - s.monthly))}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="tl-scroll">
            <p className="label">cheapest option at other request rates</p>
            <table className="tl-table">
              <thead><tr><th scope="col" className="num">requests / hour</th><th scope="col">cheapest</th><th scope="col" className="num">per month</th></tr></thead>
              <tbody>
                {r.sweep.map((x) => (
                  <tr key={x.requestsPerHour} className={x.requestsPerHour === v.requestsPerHour ? "is-selected" : undefined}>
                    <td className="num">{num(x.requestsPerHour, 1)}</td>
                    <td>{LABEL[x.best]}</td>
                    <td className="num">{money(x.monthly)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="tl-note">
            Prefix tokens only: the rest of each request costs the same whichever option you pick. A miss writes the prefix at 1.25× the input price on the 5-minute cache and 2× on the 1-hour cache; a hit reads it at the cache-read rate and resets the timer. The timer runs from the start of each request, so a long generation eats into it. Random arrivals are modelled as a Poisson stream; real traffic is burstier, so if two options are close, measure the start-to-start gaps in your logs. Claude list prices checked {PRICES_CHECKED}.
          </p>
        </section>
      </div>
    </div>
  )
}
