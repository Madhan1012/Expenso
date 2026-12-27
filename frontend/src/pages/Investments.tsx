import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid,
} from "recharts";
import {
  api, fmtDate, fmtMoney, fmtMoneyShort, INVESTMENT_TYPES, todayISO,
  type Investment, type InvestmentInput, type InvestmentOverview,
} from "../api/client";
import { Loading } from "../components/Layout";
import { ChartCard, Donut, Legend, MoneyTooltip } from "../components/charts";
import { axisProps } from "../components/chartUtils";
import { CHART_COLORS, C, colorFor } from "../theme";
import { useOnReconnected } from "../services/offlineCache";

/* ---------- SIP calculation helpers (client-side, estimates only) ---------- */

/** Effective monthly rate from an annual return. */
const monthlyRate = (annualPct: number) => Math.pow(1 + annualPct / 100, 1 / 12) - 1;

interface SipYear { year: number; invested: number; value: number; gains: number }

function sipSeries(monthly: number, annualPct: number, years: number, stepUpPct: number, lump: number): SipYear[] {
  const mr = monthlyRate(annualPct);
  let balance = lump;
  let invested = lump;
  const out: SipYear[] = [{ year: 0, invested, value: balance, gains: 0 }];
  const totalMonths = Math.max(0, Math.round(years * 12));
  for (let m = 1; m <= totalMonths; m++) {
    const yearIdx = Math.floor((m - 1) / 12);
    const contribution = monthly * Math.pow(1 + stepUpPct / 100, yearIdx);
    balance = balance * (1 + mr) + contribution;
    invested += contribution;
    if (m % 12 === 0) {
      const paise = (n: number) => Math.round(n * 100) / 100;
      out.push({ year: m / 12, invested: paise(invested), value: paise(balance), gains: paise(balance - invested) });
    }
  }
  return out;
}

/* ---------- small UI helpers ---------- */

function Num({ label, value, set, min = 0, step = 1, suffix, hint }: {
  label: string; value: number; set: (n: number) => void; min?: number; step?: number; suffix?: string; hint?: string;
}) {
  const id = `num-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <div>
      <label htmlFor={id}>{label}{suffix ? ` (${suffix})` : ""}</label>
      <input id={id} type="number" min={min} step={step} inputMode="decimal" value={Number.isFinite(value) ? value : 0}
        onChange={(e) => set(Number(e.target.value))} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <div className="muted" id={`${id}-hint`} style={{ marginTop: 4 }}>{hint}</div>}
    </div>
  );
}

function ChipRow({ values, active, format, onPick, label }: {
  values: number[]; active: number; format: (n: number) => string; onPick: (n: number) => void; label: string;
}) {
  return (
    <div className="chip-row" role="group" aria-label={label} style={{ marginTop: 8 }}>
      {values.map((v) => (
        <button key={v} type="button" className={`chip${active === v ? " active" : ""}`}
          onClick={() => onPick(v)} aria-pressed={active === v}>{format(v)}</button>
      ))}
    </div>
  );
}

/* ---------- page ---------- */

export default function Investments() {
  const [data, setData] = useState<InvestmentOverview | null>(null);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [holdingModal, setHoldingModal] = useState<{ editing: Investment | null; preset?: Partial<InvestmentInput> } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.investments());
      setErr("");
    }
    catch (e) { setErr(e instanceof Error ? e.message : "Failed to load investments"); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useOnReconnected(load);

  async function afterSave(msg: string) {
    setHoldingModal(null);
    setNotice(msg);
    await load();
    document.getElementById("holdings")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">Investments</h1>
          <p className="page-sub">Plan a SIP, see where the money goes, and track what you actually hold. Estimates only — returns are assumed, not guaranteed.</p>
        </div>
        <button className="btn primary" onClick={() => setHoldingModal({ editing: null })}>+ Add investment</button>
      </div>

      {err && <div className="alert error" role="alert">{err}</div>}
      {notice && (
        <div className="alert success" role="status">
          {notice}{" "}
          <button className="btn small ghost" onClick={() => setNotice("")} aria-label="Dismiss">✕</button>
        </div>
      )}

      {data && data.summary.count > 0 && (
        <div className="grid cols-2" style={{ alignItems: "stretch" }}>
          <PortfolioCard data={data} />
          <AllocationCard data={data} />
        </div>
      )}

      <SipCalculator onSave={(preset) => setHoldingModal({ editing: null, preset })} />

      {data && (
        <ExpenseSyncCard
          data={data}
          onSynced={async (msg) => { setNotice(msg); await load(); }}
          setErr={setErr}
        />
      )}

      {!data ? <Loading /> : (
        <Holdings
          data={data}
          onAdd={() => setHoldingModal({ editing: null })}
          onEdit={(inv) => setHoldingModal({ editing: inv })}
          reload={load}
          setErr={setErr}
        />
      )}

      {holdingModal && (
        <HoldingModal
          key={holdingModal.editing ? `edit-${holdingModal.editing.id}` : "new"}
          editing={holdingModal.editing}
          preset={holdingModal.preset}
          onClose={() => setHoldingModal(null)}
          onSaved={afterSave}
        />
      )}
    </div>
  );
}

/* ---------- portfolio summary + allocation pie ---------- */

function PortfolioCard({ data }: { data: InvestmentOverview }) {
  const s = data.summary;
  const gainColor = s.total_gain >= 0 ? "var(--green)" : "var(--red)";
  return (
    <section className="card" aria-label="Portfolio summary">
      <div className="row">
        <h3>Portfolio value</h3>
        <span className="pill accent">{s.count} holding{s.count === 1 ? "" : "s"}</span>
      </div>
      <div className="big" style={{ marginTop: 6 }}>{fmtMoney(s.total_current)}</div>
      <div className="muted">Current value across everything you track</div>
      <div className="mini-stats">
        <div>
          <div className="muted">Invested</div>
          <strong>{fmtMoney(s.total_invested)}</strong>
        </div>
        <div>
          <div className="muted">Gain</div>
          <strong style={{ color: gainColor }}>{fmtMoney(s.total_gain)}</strong>
          <div className="muted">{s.gain_pct !== null ? `${s.gain_pct >= 0 ? "+" : ""}${s.gain_pct.toFixed(1)}%` : "—"}</div>
        </div>
        <div>
          <div className="muted">Going in monthly</div>
          <strong>{fmtMoney(s.monthly_total)}</strong>
          <div className="muted">contributions</div>
        </div>
      </div>
    </section>
  );
}

function AllocationCard({ data }: { data: InvestmentOverview }) {
  const [mode, setMode] = useState<"type" | "holding">("type");
  const slices = useMemo(() => {
    if (mode === "type") {
      return data.by_type
        .filter((b) => b.current > 0)
        .sort((a, b) => b.current - a.current)
        .map((b) => ({ name: b.type, value: b.current, color: colorFor(b.type), note: `${b.count} holding${b.count === 1 ? "" : "s"}` }));
    }
    return [...data.investments]
      .filter((i) => i.current_value > 0)
      .sort((a, b) => b.current_value - a.current_value)
      .map((inv, i) => ({
        name: inv.name,
        value: inv.current_value,
        color: CHART_COLORS[i % CHART_COLORS.length],
        note: inv.gain_pct !== null ? `${inv.gain_pct >= 0 ? "+" : ""}${inv.gain_pct.toFixed(1)}%` : undefined,
      }));
  }, [data, mode]);

  const total = slices.reduce((sum, s) => sum + s.value, 0);

  return (
    <ChartCard
      title="Allocation"
      sub={mode === "type" ? "Current value by asset type" : "Current value by holding"}
      actions={
        <div className="seg" style={{ maxWidth: 220 }} role="group" aria-label="Allocation grouping">
          <button type="button" className={mode === "type" ? "active" : ""} aria-pressed={mode === "type"} onClick={() => setMode("type")}>By type</button>
          <button type="button" className={mode === "holding" ? "active" : ""} aria-pressed={mode === "holding"} onClick={() => setMode("holding")}>By holding</button>
        </div>
      }
    >
      <div className="alloc-chart">
        <Donut
          data={slices}
          height={200}
          centerValue={fmtMoneyShort(total)}
          centerLabel="current value"
          emptyText="Add current values to see the allocation."
        />
        <Legend items={slices.map((s) => ({ name: s.name, value: s.value, color: s.color, note: s.note }))} />
      </div>
    </ChartCard>
  );
}

/* ---------- SIP calculator ---------- */

const RETURN_PROFILES: { label: string; pct: number }[] = [
  { label: "Conservative 8%", pct: 8 },
  { label: "Balanced 12%", pct: 12 },
  { label: "Growth 14%", pct: 14 },
];

function SipCalculator({ onSave }: { onSave: (preset: InvestmentInput) => void }) {
  const [monthly, setMonthly] = useState(10000);
  const [annual, setAnnual] = useState(12);
  const [years, setYears] = useState(15);
  const [stepUp, setStepUp] = useState(0);
  const [lump, setLump] = useState(0);
  const [inflation, setInflation] = useState(6);
  const [showTable, setShowTable] = useState(false);
  const [showValue, setShowValue] = useState(true);
  const [showRealValue, setShowRealValue] = useState(false);
  const [showNoStep, setShowNoStep] = useState(false);
  const [showInvested, setShowInvested] = useState(true);

  const series = useMemo(() => sipSeries(monthly, annual, years, stepUp, lump), [monthly, annual, years, stepUp, lump]);
  // Same plan, read three ways: nominal (with step-up), in today's money
  // (deflated by the inflation assumption), and flat with no step-up at all.
  const chartSeries = useMemo(() => {
    const paise = (n: number) => Math.round(n * 100) / 100;
    const flat = stepUp > 0 ? sipSeries(monthly, annual, years, 0, lump) : null;
    return series.map((r, i) => ({
      ...r,
      realValue: paise(r.value / Math.pow(1 + inflation / 100, r.year)),
      noStepValue: flat ? (flat[i]?.value ?? r.value) : r.value,
      noStepInvested: flat ? (flat[i]?.invested ?? r.invested) : r.invested,
    }));
  }, [series, monthly, annual, years, stepUp, lump, inflation]);
  const flatLast = chartSeries[chartSeries.length - 1];
  const last = series[series.length - 1];
  const realValue = last.value / Math.pow(1 + inflation / 100, years);
  const multiple = last.invested > 0 ? last.value / last.invested : 0;
  const gains = Math.max(0, last.gains);
  const advancedOn = stepUp > 0 || lump > 0 || inflation !== 6;
  const valid = monthly > 0 && years > 0;

  const mix = [
    { name: "Your contributions", value: last.invested, color: C.invested, note: "money you put in" },
    { name: "Estimated gains", value: gains, color: C.gains, note: "assumed growth" },
  ];

  function save() {
    onSave({
      name: `SIP ${fmtMoney(monthly)}/mo · ${years}y`,
      type: "SIP",
      invested: last.invested,
      current_value: lump || last.invested,
      monthly_contribution: monthly,
      expected_return: annual,
      start_date: todayISO(),
      notes: `${fmtMoney(monthly)}/month for ${years}y at ${annual}%${stepUp ? `, ${stepUp}% yearly step-up` : ""}${lump ? `, plus ${fmtMoney(lump)} lump sum` : ""}. Projected ${fmtMoney(last.value)} (estimate).`,
    });
  }

  return (
    <section className="card" aria-label="SIP calculator">
      <div className="chart-head">
        <div>
          <h3>SIP planner</h3>
          <p className="chart-sub">Drag the sliders or type exact amounts — every chart updates instantly.</p>
        </div>
      </div>

      <div className="grid cols-2-wide" style={{ alignItems: "start", marginTop: 12 }}>
        <div>
          <div>
            <label htmlFor="sip-monthly">Monthly SIP (₹)</label>
            <input id="sip-monthly" type="range" className="slider" min={500} max={100000} step={1} value={Math.min(100000, monthly)}
              onChange={(e) => setMonthly(Number(e.target.value))} aria-valuetext={`${fmtMoney(monthly)} per month`} />
            <div className="slider-row">
              <input type="number" min={0} step={0.01} inputMode="decimal" value={monthly} onChange={(e) => setMonthly(Math.max(0, Number(e.target.value)))}
                aria-label="Monthly SIP amount in rupees" style={{ maxWidth: 160 }} />
              <span className="muted">per month — exact amounts allowed</span>
            </div>
            <ChipRow label="Quick monthly amounts" values={[5000, 10000, 25000, 50000]} active={monthly}
              format={(n) => fmtMoneyShort(n)} onPick={setMonthly} />
          </div>

          <div style={{ marginTop: 18 }}>
            <label htmlFor="sip-return">Expected return (% / year)</label>
            <input id="sip-return" type="range" className="slider" min={4} max={18} step={0.5} value={annual}
              onChange={(e) => setAnnual(Number(e.target.value))} aria-valuetext={`${annual}% per year`} />
            <div className="slider-row">
              <input type="number" min={0} step={0.5} value={annual} onChange={(e) => setAnnual(Math.max(0, Number(e.target.value)))}
                aria-label="Annual return percentage" style={{ maxWidth: 110 }} />
              <span className="muted">% per year, assumed</span>
            </div>
            <div className="chip-row" role="group" aria-label="Return profiles" style={{ marginTop: 8 }}>
              {RETURN_PROFILES.map((p) => (
                <button key={p.pct} type="button" className={`chip${annual === p.pct ? " active" : ""}`}
                  onClick={() => setAnnual(p.pct)} aria-pressed={annual === p.pct}>{p.label}</button>
              ))}
            </div>
          </div>

          <div style={{ marginTop: 18 }}>
            <label htmlFor="sip-years">Duration: {years} year{years === 1 ? "" : "s"}</label>
            <input id="sip-years" type="range" className="slider" min={1} max={40} step={1} value={years}
              onChange={(e) => setYears(Number(e.target.value))} aria-valuetext={`${years} years`} />
            <div className="slider-row">
              <input type="number" min={0} max={40} step={1} value={years}
                onChange={(e) => setYears(Math.max(0, Math.min(40, Number(e.target.value) || 0)))}
                aria-label="Duration in years" style={{ maxWidth: 110 }} />
              <span className="muted">years</span>
            </div>
            <ChipRow label="Quick durations" values={[10, 15, 20, 25, 30]} active={years}
              format={(n) => `${n}y`} onPick={setYears} />
          </div>

          <details className="disclosure" open={advancedOn || undefined}>
            <summary>Advanced options{advancedOn ? " (in use)" : ""}</summary>
            <div className="form-grid" style={{ marginTop: 12 }}>
              <Num label="Annual step-up" suffix="% / year" value={stepUp} set={setStepUp}
                hint="Raises your monthly amount once a year." />
              <Num label="Starting lump sum" suffix="₹" value={lump} set={setLump} step={0.01}
                hint="Optional amount invested today — exact to the paise." />
              <Num label="Inflation assumption" suffix="% / year" value={inflation} set={setInflation} step={0.5}
                hint="Used for the after-inflation line on the graph and the “in today’s money” figure." />
            </div>
          </details>
        </div>

        <div className="results-panel" aria-live="polite">
          <div className="muted">Estimated value in {years} year{years === 1 ? "" : "s"} at {annual}%</div>
          <div className="big" style={{ color: "var(--accent)" }}>{fmtMoney(last.value)}</div>

          <div style={{ marginTop: 12 }}>
            <ChartCard title="Where the value comes from" sub="Your money vs assumed market growth">
              <Donut
                data={mix}
                height={220}
                centerValue={fmtMoneyShort(last.value)}
                centerLabel={`after ${years}y`}
                emptyText="Set a monthly amount or lump sum to see the split."
              />
              <Legend items={mix} />
            </ChartCard>
          </div>

          <button className="btn primary" style={{ marginTop: 16, width: "100%" }} onClick={save} disabled={!valid}>
            Save this plan as an investment
          </button>
          <p className="muted" style={{ marginBottom: 0, marginTop: 10 }}>Compounding uses the effective monthly rate. Markets don’t grow in a straight line — treat this as a planning estimate.</p>
        </div>
      </div>

      <div className="plan-facts">
        <div>
          <span className="muted">Money multiple</span>
          <strong>{multiple ? `${multiple.toFixed(2)}×` : "—"}</strong>
        </div>
        <div>
          <span className="muted">In today’s money ({inflation}% inflation)</span>
          <strong>{fmtMoney(realValue)}</strong>
        </div>
        {stepUp > 0 && (
          <div>
            <span className="muted">Without step-up (flat {fmtMoney(monthly)}/mo)</span>
            <strong>{fmtMoney(flatLast.noStepValue)}</strong>
          </div>
        )}
        <div>
          <span className="muted">You’d put in per year</span>
          <strong>{fmtMoney(monthly * 12)}{stepUp > 0 ? ` · +${stepUp}%/yr` : ""}</strong>
        </div>
      </div>

      <div style={{ marginTop: 26 }}>
        <div className="chart-head">
          <div>
            <h3>Growth over time</h3>
            <p className="chart-sub">
              Estimated value against the money you contribute — toggle the after-inflation
              (today’s money) and without-step-up lines to compare scenarios.
            </p>
          </div>
        </div>
        <div className="chip-row" role="group" aria-label="Graph lines" style={{ margin: "4px 0 10px" }}>
          <button type="button" className={`chip${showValue ? " active" : ""}`} aria-pressed={showValue}
            onClick={() => setShowValue((v) => !v)}>
            <span className="dot" style={{ background: C.gains, marginRight: 6 }} />
            Estimated value{stepUp > 0 ? ` · +${stepUp}% step-up` : ""}
          </button>
          <button type="button" className={`chip${showRealValue ? " active" : ""}`} aria-pressed={showRealValue}
            disabled={inflation <= 0} onClick={() => setShowRealValue((v) => !v)}
            title={inflation <= 0 ? "Set an inflation assumption above to see today's-money values" : `Value deflated by ${inflation}% yearly inflation`}>
            <span className="dot" style={{ background: CHART_COLORS[1], marginRight: 6 }} />
            After inflation · {inflation}%
          </button>
          <button type="button" className={`chip${showNoStep ? " active" : ""}`} aria-pressed={showNoStep}
            disabled={stepUp <= 0} onClick={() => setShowNoStep((v) => !v)}
            title={stepUp <= 0 ? "Set an annual step-up in Advanced options to compare against a flat SIP" : `Same plan with a flat ${fmtMoney(monthly)}/month — no yearly step-up`}>
            <span className="dot" style={{ background: CHART_COLORS[2], marginRight: 6 }} />
            Without step-up
          </button>
          <button type="button" className={`chip${showInvested ? " active" : ""}`} aria-pressed={showInvested}
            onClick={() => setShowInvested((v) => !v)}>
            <span className="dot" style={{ background: C.invested, marginRight: 6 }} />
            Your contributions
          </button>
        </div>
        {series.length < 2 ? <p className="muted">Enter at least a year of duration to see growth.</p> : (
          <ResponsiveContainer width="100%" height={280}>
            <AreaChart data={chartSeries} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
              <defs>
                <linearGradient id="sipValueFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.gains} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={C.gains} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
              <XAxis dataKey="year" tickFormatter={(v: number) => `Yr ${v}`} {...axisProps} />
              <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={72} {...axisProps} />
              <Tooltip content={<MoneyTooltip />} />
              {showValue && (
                <Area isAnimationActive={false} type="monotone" dataKey="value"
                  name={stepUp > 0 ? `Estimated value (+${stepUp}% step-up)` : "Estimated value"}
                  stroke={C.gains} strokeWidth={2} fill="url(#sipValueFill)" />
              )}
              {showRealValue && inflation > 0 && (
                <Area isAnimationActive={false} type="monotone" dataKey="realValue"
                  name={`After inflation (${inflation}%, today's money)`}
                  stroke={CHART_COLORS[1]} strokeWidth={2} strokeDasharray="6 4" fill={CHART_COLORS[1]} fillOpacity={0} />
              )}
              {showNoStep && stepUp > 0 && (
                <Area isAnimationActive={false} type="monotone" dataKey="noStepValue"
                  name={`Without step-up (flat ${fmtMoney(monthly)}/mo)`}
                  stroke={CHART_COLORS[2]} strokeWidth={2} strokeDasharray="6 4" fill={CHART_COLORS[2]} fillOpacity={0} />
              )}
              {showInvested && (
                <Area isAnimationActive={false} type="monotone" dataKey="invested" name="Your contributions" stroke={C.invested} strokeWidth={2} fill={C.invested} fillOpacity={0.10} />
              )}
            </AreaChart>
          </ResponsiveContainer>
        )}
        <button type="button" className="btn small" onClick={() => setShowTable((v) => !v)} aria-expanded={showTable}>
          {showTable ? "Hide year-by-year table" : "Show year-by-year table"}
        </button>
        {showTable && (
          <div style={{ overflowX: "auto", maxHeight: 320, overflowY: "auto", marginTop: 12 }}>
            <table>
              <thead><tr><th>Year</th><th className="num">Invested</th><th className="num">Value{stepUp > 0 ? ` (+${stepUp}% step-up)` : ""}</th>
                {inflation > 0 && <th className="num">After inflation ({inflation}%)</th>}
                {stepUp > 0 && <th className="num">Without step-up</th>}
                <th className="num">Gains</th></tr></thead>
              <tbody>
                {chartSeries.map((r) => (
                  <tr key={r.year}><td>{r.year === 0 ? "Start" : `Year ${r.year}`}</td>
                    <td className="num">{fmtMoney(r.invested)}</td>
                    <td className="num">{fmtMoney(r.value)}</td>
                    {inflation > 0 && <td className="num">{fmtMoney(r.realValue)}</td>}
                    {stepUp > 0 && <td className="num">{fmtMoney(r.noStepValue)}</td>}
                    <td className="num" style={{ color: r.gains >= 0 ? "var(--green)" : "var(--red)" }}>{fmtMoney(r.gains)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------- sync from expenses ---------- */

function ExpenseSyncCard({ data, onSynced, setErr }: {
  data: InvestmentOverview;
  onSynced: (msg: string) => Promise<void>;
  setErr: (m: string) => void;
}) {
  const [syncing, setSyncing] = useState(false);
  const fromExpenses = data.from_expenses ?? { total: 0, count: 0, groups: [] };
  const unsynced = fromExpenses.groups.filter((g) => g.investment_id === null);
  const unsyncedTotal = unsynced.reduce((s, g) => s + g.total, 0);

  async function sync() {
    setSyncing(true);
    setErr("");
    try {
      const r = await api.syncInvestmentExpenses();
      const parts: string[] = [];
      if (r.created) parts.push(`${r.created} holding${r.created === 1 ? "" : "s"} created`);
      if (r.updated) parts.push(`${r.updated} holding${r.updated === 1 ? "" : "s"} updated`);
      if (r.linked_existing) parts.push(`${r.linked_existing} matched to an existing holding`);
      if (r.unlinked) parts.push(`${r.unlinked} unlinked (expense removed)`);
      await onSynced(parts.length
        ? `Synced from Expenses — ${parts.join(", ")}. Invested amounts now match your Investment expenses; edit current values to track gains.`
        : "Expenses already in sync with your holdings.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <section className="card" aria-label="Investments recorded as expenses">
      <div className="page-head" style={{ alignItems: "center" }}>
        <div>
          <h3 style={{ margin: 0 }}>Investments in Expenses</h3>
          <p className="muted" style={{ margin: "2px 0 0" }}>
            {fromExpenses.count === 0
              ? "No expenses are categorised “Investment” yet. Categorise a purchase as Investment on the Expenses page and it can be synced here."
              : `${fmtMoney(fromExpenses.total)} across ${fromExpenses.count} expense transaction${fromExpenses.count === 1 ? "" : "s"} in ${fromExpenses.groups.length} named purchase${fromExpenses.groups.length === 1 ? "" : "s"}. Syncing turns each into a holding below — invested matches the expenses, current value stays yours to edit.`}
          </p>
        </div>
        {fromExpenses.count > 0 && (
          <button className="btn primary" onClick={() => void sync()} disabled={syncing}>
            {syncing ? "Syncing…" : unsynced.length ? `Sync ${fmtMoney(unsyncedTotal)} from Expenses` : "Re-sync from Expenses"}
          </button>
        )}
      </div>
      {fromExpenses.groups.length > 0 && (
        <div style={{ marginTop: 10 }}>
          {fromExpenses.groups.map((g) => (
            <div key={g.name} className="row row-wrap" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
              <span style={{ minWidth: 0 }}>
                <strong>{g.name}</strong>{" "}
                <span className="muted">
                  · {fmtMoney(g.total)} · {g.count} transaction{g.count === 1 ? "" : "s"} · since {fmtDate(g.first_date)}
                </span>
              </span>
              <span className={`pill ${g.investment_id !== null ? "accent" : "warn"}`}>
                {g.investment_id !== null ? "Synced" : "Not synced"}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ---------- Holdings ---------- */

type HoldingSort = "newest" | "value" | "gain";

function Holdings({ data, onAdd, onEdit, reload, setErr }: {
  data: InvestmentOverview;
  onAdd: () => void;
  onEdit: (inv: Investment) => void;
  reload: () => Promise<void>;
  setErr: (m: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [sort, setSort] = useState<HoldingSort>("newest");

  const typesPresent = useMemo(() => [...new Set(data.investments.map((i) => i.type))], [data]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = data.investments.filter((inv) =>
      (typeFilter === "all" || inv.type === typeFilter) &&
      (!q || inv.name.toLowerCase().includes(q) || (inv.notes ?? "").toLowerCase().includes(q)),
    );
    list.sort((a, b) => {
      if (sort === "value") return b.current_value - a.current_value;
      if (sort === "gain") return (b.gain_pct ?? -Infinity) - (a.gain_pct ?? -Infinity);
      return b.id - a.id;
    });
    return list;
  }, [data, query, typeFilter, sort]);

  async function remove(inv: Investment) {
    if (!confirm(`Delete “${inv.name}”? This only removes it from the tracker.`)) return;
    try {
      await api.deleteInvestment(inv.id);
      await reload();
    } catch (ex) { setErr(ex instanceof Error ? ex.message : "Delete failed"); }
  }

  return (
    <section className="card" id="holdings" aria-label="Your investments" style={{ scrollMarginTop: 84 }}>
      <div className="page-head">
        <div>
          <h2 style={{ margin: "0 0 2px", fontSize: 18 }}>My investments</h2>
          <p className="muted" style={{ margin: 0 }}>
            {data.investments.length === 0
              ? "Nothing tracked yet — add a holding, or save the SIP plan above."
              : `${visible.length} of ${data.investments.length} holding${data.investments.length === 1 ? "" : "s"}`}
          </p>
        </div>
        <button className="btn primary" onClick={onAdd}>+ Add investment</button>
      </div>

      {data.investments.length > 0 && (
        <div className="filter-grid" style={{ marginTop: 14 }}>
          <input className="filter-search" type="search" placeholder="Search name or notes…" value={query} onChange={(e) => setQuery(e.target.value)}
            aria-label="Search holdings" />
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Filter by type">
            <option value="all">All types</option>
            {typesPresent.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as HoldingSort)} aria-label="Sort holdings">
            <option value="newest">Newest first</option>
            <option value="value">Highest current value</option>
            <option value="gain">Highest gain %</option>
          </select>
        </div>
      )}

      {visible.length === 0 && data.investments.length > 0 && (
        <div className="empty" style={{ marginTop: 16 }}>
          <p style={{ margin: 0 }}>No holdings match this search/filter.{" "}
            <button className="btn small" onClick={() => { setQuery(""); setTypeFilter("all"); }}>Clear</button></p>
        </div>
      )}

      <div className="grid cols-2" style={{ marginTop: data.investments.length ? 16 : 0 }}>
        {visible.map((inv) => (
          <div key={inv.id} className="holding-card">
            <div className="row" style={{ alignItems: "flex-start" }}>
              <div style={{ minWidth: 0 }}>
                <strong style={{ fontSize: 16 }}>{inv.name}</strong>
                <div className="muted">{inv.notes || " "}</div>
              </div>
              <span style={{ whiteSpace: "nowrap", display: "flex", gap: 6 }}>
                {inv.synced_from_expenses && <span className="pill accent" title={`Includes ${(inv.source_tx_ids?.length ?? 0)} expense transaction(s) categorised Investment`}>From Expenses</span>}
                <span className="pill grey">{inv.type}</span>
              </span>
            </div>
            <div style={{ marginTop: 10 }}>
              <span className="stat-value" style={{ fontSize: 22 }}>{fmtMoney(inv.current_value)}</span>
              <span className="muted"> current · {fmtMoney(inv.invested)} invested · </span>
              <strong style={{ color: inv.gain >= 0 ? "var(--green)" : "var(--red)" }}>
                {fmtMoney(inv.gain)}{inv.gain_pct !== null && <> ({inv.gain_pct >= 0 ? "+" : ""}{inv.gain_pct.toFixed(1)}%)</>}
              </strong>
            </div>
            {inv.invested > 0 && (
              <div className="progress" style={{ marginTop: 10 }} role="img"
                aria-label={`${inv.name}: ${inv.gain_pct?.toFixed(1) ?? 0}% gain`}>
                <div style={{ width: `${Math.max(0, Math.min(100, 50 + (inv.gain_pct ?? 0)))}%`, background: inv.gain >= 0 ? "var(--green)" : "var(--red)" }} />
              </div>
            )}
            <div className="row row-wrap" style={{ marginTop: 10 }}>
              <span className="muted">
                {inv.monthly_contribution > 0 && <>{fmtMoney(inv.monthly_contribution)}/mo · </>}
                {inv.expected_return > 0 && <>~{inv.expected_return}%/yr assumed · </>}
                {inv.start_date ? `since ${fmtDate(inv.start_date)}` : "no start date"}
              </span>
              <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button className="btn small" onClick={() => onEdit(inv)}>Edit</button>
                <button className="btn small danger" onClick={() => remove(inv)}>Delete</button>
              </span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------- Add / edit holding modal ---------- */

function HoldingModal({ editing, preset, onClose, onSaved }: {
  editing: Investment | null;
  preset?: Partial<InvestmentInput>;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [name, setName] = useState(editing?.name ?? preset?.name ?? "");
  const [type, setType] = useState(editing?.type ?? preset?.type ?? "SIP");
  const [invested, setInvested] = useState(editing?.invested ?? preset?.invested ?? 0);
  const [currentValue, setCurrentValue] = useState(editing?.current_value ?? preset?.current_value ?? 0);
  const [monthly, setMonthly] = useState(editing?.monthly_contribution ?? preset?.monthly_contribution ?? 0);
  const [expected, setExpected] = useState(editing?.expected_return ?? preset?.expected_return ?? 12);
  const [startDate, setStartDate] = useState(editing?.start_date ?? preset?.start_date ?? todayISO());
  const [notes, setNotes] = useState(editing?.notes ?? preset?.notes ?? "");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const gain = currentValue - invested;
  const gainPct = invested > 0 ? (gain / invested) * 100 : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    if (!name.trim()) return setErr("Give the investment a name.");
    if (invested < 0 || currentValue < 0) return setErr("Amounts can’t be negative.");
    setSaving(true);
    const paise = (n: number) => Math.round(n * 100) / 100;
    const body: InvestmentInput = {
      name: name.trim(), type, invested: paise(invested), current_value: paise(currentValue),
      monthly_contribution: paise(monthly), expected_return: expected,
      start_date: startDate || null, notes: notes.trim(),
    };
    try {
      if (editing) await api.updateInvestment(editing.id, body);
      else await api.createInvestment(body);
      onSaved(editing ? `Updated “${body.name}”.` : `Added “${body.name}” to My investments.`);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Failed to save investment");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={editing ? "Edit investment" : "Add investment"}
        onClick={(e) => e.stopPropagation()}>
        <form onSubmit={save}>
          <div className="row">
            <h2 style={{ margin: 0 }}>{editing ? "Edit investment" : "Add investment"}</h2>
            <button type="button" className="btn ghost small" onClick={onClose} aria-label="Close">✕</button>
          </div>
          <div style={{ height: 12 }} />
          <div className="form-grid">
            <div>
              <label htmlFor="inv-name">Name</label>
              <input id="inv-name" value={name} autoFocus onChange={(e) => setName(e.target.value)} placeholder="e.g. Flexi-cap fund SIP" />
            </div>
            <div>
              <label htmlFor="inv-type">Type</label>
              <select id="inv-type" value={type} onChange={(e) => setType(e.target.value)}>
                {INVESTMENT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <Num label="Amount invested so far" suffix="₹" value={invested} set={setInvested} step={0.01}
              hint="Exact to the paise — e.g. 1423.39." />
            <Num label="Current value" suffix="₹" value={currentValue} set={setCurrentValue} step={0.01}
              hint={gainPct !== null ? `Gain ${fmtMoney(gain)} (${gainPct >= 0 ? "+" : ""}${gainPct.toFixed(1)}%)` : undefined} />
            <Num label="Monthly contribution" suffix="₹ / month" value={monthly} set={setMonthly} step={0.01} />
            <Num label="Expected return" suffix="% / year" value={expected} set={setExpected} step={0.5} />
            <div>
              <label htmlFor="inv-start">Start date</label>
              <input id="inv-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </div>
            <div>
              <label htmlFor="inv-notes">Notes</label>
              <input id="inv-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Fund, folio, maturity…" />
            </div>
          </div>
          {err && <p className="alert error" role="alert" style={{ marginTop: 12 }}>{err}</p>}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn primary" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Add investment"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
