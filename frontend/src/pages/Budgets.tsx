import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer, PieChart, Pie, Cell, Tooltip,
  ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, ReferenceLine,
} from "recharts";
import {
  api, EXPENSE_CATEGORIES, fmtDate, fmtMoney, fmtMoneyShort, toISODate, todayISO,
  type BudgetOverview, type BudgetPeriod, type Report,
} from "../api/client";
import { Loading } from "../components/Layout";
import { ChartCard, MoneyTooltip } from "../components/charts";
import { axisProps } from "../components/chartUtils";
import { C, colorFor } from "../theme";
import BudgetSimulator from "./BudgetSimulator";
import { useOnReconnected } from "../services/offlineCache";

const addDays = (iso: string, delta: number) => {
  const [y, m, d] = iso.split("-").map(Number);
  return toISODate(new Date(y, m - 1, d + delta));
};
const daysBetween = (a: string, b: string) =>
  Math.round((new Date(b).getTime() - new Date(a).getTime()) / 864e5) + 1;
const thisMonthRange = (): [string, string] => {
  const now = new Date();
  return [toISODate(new Date(now.getFullYear(), now.getMonth(), 1)), toISODate(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
};
const last30Range = (): [string, string] => [addDays(todayISO(), -29), todayISO()];
/** Bounds of a calendar month given as "YYYY-MM" (e.g. "2026-12" → Dec 1–31). */
const monthRange = (ym: string): [string, string] => {
  const [y, m] = ym.split("-").map(Number);
  return [toISODate(new Date(y, m - 1, 1)), toISODate(new Date(y, m, 0))];
};
const monthOf = (iso: string) => iso.slice(0, 7);

interface DraftRow { id: number | null; category: string; amount: string }
interface PieSlice {
  name: string;
  value: number;
  spent?: number;
  allocated?: number;
  remaining?: number;
  color: string;
}

/** Stable comparison key so formatting differences ("8000" vs "8000.0") don't look like edits. */
function normalize(total: string, rows: DraftRow[]) {
  return JSON.stringify([
    Number(total) || 0,
    rows
      .map((r) => [r.category.trim().toLowerCase(), Number(r.amount) || 0] as [string, number])
      .sort((a, b) => a[0].localeCompare(b[0])),
  ]);
}

export default function Budgets() {
  const [start, setStart] = useState(() => thisMonthRange()[0]);
  const [end, setEnd] = useState(() => thisMonthRange()[1]);
  const [data, setData] = useState<BudgetOverview | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [periods, setPeriods] = useState<BudgetPeriod[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<"allocated" | "spent">("allocated");
  const [view, setView] = useState<"plan" | "sim">("plan");

  const [totalInput, setTotalInput] = useState("");
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [newCat, setNewCat] = useState("");
  const [newAmt, setNewAmt] = useState("");
  const [saving, setSaving] = useState(false);

  const rangeValid = Boolean(start && end && end >= start);
  const totalDays = rangeValid ? daysBetween(start, end) : 0;

  const overall = data?.budgets.find((b) => b.category === "Overall" && !b.account_id) ?? null;
  const serverRows = useMemo(
    () => (data?.budgets ?? []).filter((b) => b.category !== "Overall" && !b.account_id),
    [data],
  );
  const serverSig = useMemo(
    () => normalize(overall ? String(overall.limit_amount) : "",
      serverRows.map((b) => ({ id: b.id, category: b.category, amount: String(b.limit_amount) }))),
    [overall, serverRows],
  );
  const dirty = useMemo(() => normalize(totalInput, rows) !== serverSig, [totalInput, rows, serverSig]);

  const load = useCallback(async () => {
    if (!rangeValid) return;
    setLoading(true);
    setErr("");
    try {
      const [overview, saved, rep] = await Promise.all([
        api.budgetsRange(start, end),
        api.budgetPeriods().catch(() => [] as BudgetPeriod[]),
        api.report("all", start, end).catch(() => null),
      ]);
      setData(overview);
      setPeriods(saved);
      setReport(rep);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load budget");
    } finally {
      setLoading(false);
    }
  }, [start, end, rangeValid]);

  useEffect(() => { load(); }, [load]);
  useOnReconnected(load);

  // Adopt whatever the server has for this period as the editing baseline.
  useEffect(() => {
    if (!data) return;
    const total = data.budgets.find((b) => b.category === "Overall" && !b.account_id);
    setTotalInput(total ? String(total.limit_amount) : "");
    setRows(
      data.budgets
        .filter((b) => b.category !== "Overall" && !b.account_id)
        .map((b) => ({ id: b.id, category: b.category, amount: String(b.limit_amount) })),
    );
    setNewCat("");
    setNewAmt("");
  }, [data]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  /** Actual spending in the period, by category — independent of what has a slice. */
  const spending = useMemo(() => {
    const list = (report?.by_category ?? []).filter((c) => c.expense > 0);
    const map = new Map(list.map((c) => [c.category, c.expense]));
    return { list, map, total: report?.total_expense ?? data?.summary.expense ?? 0 };
  }, [report, data]);

  const knownCategories = useMemo(() => {
    const cats = new Set<string>(EXPENSE_CATEGORIES);
    spending.list.forEach((c) => cats.add(c.category));
    rows.forEach((r) => cats.add(r.category));
    return [...cats];
  }, [spending, rows]);


  const total = Number(totalInput) || 0;
  const allocSum = rows.reduce((acc, r) => acc + (Number(r.amount) || 0), 0);
  const unallocated = total > 0 ? Math.round((total - allocSum) * 100) / 100 : null;
  const overAllocated = unallocated !== null && unallocated < 0;
  const s = data?.summary;
  const spentTotal = spending.total;
  const perDay = total > 0 && totalDays > 0 ? total / totalDays : null;
  const spentPct = overall && overall.limit_amount > 0 ? Math.min(100, (spentTotal / overall.limit_amount) * 100) : 0;

  /* ---------- pie ---------- */

  const pieSlices = useMemo<PieSlice[]>(() => {
    if (mode === "allocated") {
      const slices: PieSlice[] = rows
        .map((r) => {
          const allocated = Number(r.amount) || 0;
          const spent = spending.map.get(r.category) ?? 0;
          return { name: r.category, value: allocated, allocated, spent, remaining: allocated - spent, color: colorFor(r.category) };
        })
        .filter((x) => x.value > 0);
      if (unallocated !== null && unallocated > 0) {
        slices.push({ name: "Unallocated", value: unallocated, allocated: unallocated, spent: 0, color: C.neutral });
      }
      return slices;
    }
    return spending.list
      .map((c) => ({
        name: c.category,
        value: c.expense,
        spent: c.expense,
        allocated: rows.find((r) => r.category === c.category) ? Number(rows.find((r) => r.category === c.category)!.amount) : 0,
        color: colorFor(c.category),
      }))
      .sort((a, b) => b.value - a.value);
  }, [mode, rows, spending, unallocated]);

  const pieTotal = pieSlices.reduce((acc, x) => acc + x.value, 0);

  /** Day-by-day cumulative spend against an even pace for the whole period. */
  const pace = useMemo(() => {
    if (!rangeValid || totalDays <= 0) return [];
    const spendByDay = new Map<string, number>();
    report?.daily.forEach((d) => spendByDay.set(d.date, d.expense));
    let cumulative = 0;
    return Array.from({ length: totalDays }, (_, i) => {
      const date = addDays(start, i);
      cumulative += spendByDay.get(date) ?? 0;
      return {
        date,
        spend: Math.round(cumulative),
        plan: total > 0 ? Math.round((total * (i + 1)) / totalDays) : null,
      };
    });
  }, [rangeValid, totalDays, report, start, total]);

  /* ---------- actions ---------- */

  function changePeriod(nextStart: string, nextEnd: string) {
    if (dirty && !confirm("Discard your unsaved budget changes for this period?")) return;
    setStart(nextStart);
    setEnd(nextEnd);
  }

  function addRow(cat: string, amt: string) {
    const c = cat.trim();
    if (!c) { setErr("Pick or type a category first."); return; }
    if (c.toLowerCase() === "overall") { setErr("Use the total limit for an overall cap — a slice must be a category."); return; }
    if (rows.some((r) => r.category.toLowerCase() === c.toLowerCase())) { setErr(`“${c}” is already in the split.`); return; }
    if (!(Number(amt) > 0)) { setErr(`Enter how much of the total goes to ${c}.`); return; }
    setErr("");
    setRows((rs) => [...rs, { id: null, category: c, amount: amt }]);
    setNewCat("");
    setNewAmt("");
  }

  function removeRow(index: number) {
    setRows((rs) => rs.filter((_, i) => i !== index));
  }

  function setRowAmount(index: number, amount: string) {
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, amount } : r)));
  }

  /** Divide the period total across every slice to the paise, remainder cents first. */
  function splitEvenly() {
    const totalValue = Number(totalInput) || 0;
    if (!(totalValue > 0)) { setErr("Set the total for the period before splitting it evenly."); return; }
    if (rows.length === 0) { setErr("Add at least one category slice first."); return; }
    setErr("");
    const cents = Math.round(totalValue * 100);
    const base = Math.floor(cents / rows.length);
    const extra = cents - base * rows.length;
    setRows((rs) => rs.map((r, i) => ({
      ...r,
      amount: ((base + (i < extra ? 1 : 0)) / 100).toFixed(2),
    })));
  }

  function fillRemaining(index: number) {
    const totalValue = Number(totalInput) || 0;
    if (!(totalValue > 0)) return;
    const others = rows.reduce((sum, r, i) => (i === index ? sum : sum + (Number(r.amount) || 0)), 0);
    const rest = Math.round((totalValue - others) * 100) / 100;
    if (rest <= 0) return;
    setRowAmount(index, String(rest));
  }

  function validate(): string | null {
    if (totalInput !== "" && !(Number(totalInput) > 0)) return "The total must be more than ₹0 — or clear it to remove the cap.";
    const seen = new Set<string>();
    for (const r of rows) {
      if (!r.category.trim()) return "Every slice needs a category name.";
      if (seen.has(r.category.trim().toLowerCase())) return `“${r.category}” appears twice — merge those slices.`;
      seen.add(r.category.trim().toLowerCase());
      if (!(Number(r.amount) > 0)) return `Enter an amount for ${r.category}.`;
    }
    return null;
  }

  async function save() {
    const problem = validate();
    if (problem) { setErr(problem); return; }
    setErr(""); setNotice("");
    setSaving(true);
    try {
      const updated = await api.saveBudgetPeriod({
        start_date: start,
        end_date: end,
        total_limit: totalInput === "" ? null : Number(totalInput),
        allocations: rows.map((r) => ({ category: r.category.trim(), limit_amount: Number(r.amount) })),
      });
      setData(updated);
      setNotice(`Saved — ${totalInput ? `${fmtMoney(Number(totalInput))} total, ` : ""}${fmtMoney(allocSum)} split across ${rows.length} categor${rows.length === 1 ? "y" : "ies"}.`);
      api.budgetPeriods().then(setPeriods).catch(() => {});
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn’t save the budget");
    } finally {
      setSaving(false);
    }
  }

  async function clearPeriod() {
    if (!confirm(`Delete the whole budget for ${fmtDate(start)} – ${fmtDate(end)}? Expenses are not affected.`)) return;
    try {
      await api.clearBudgetPeriod(start, end);
      setNotice("Cleared this period’s budget.");
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : "Couldn’t clear the period"); }
  }

  async function copyPrevious() {
    if (dirty && !confirm("Discard your unsaved changes and copy the previous period instead?")) return;
    setErr(""); setNotice("");
    try {
      const r = await api.copyPreviousBudgetsRange(start, end);
      setNotice(r.copied > 0
        ? `Copied ${r.copied} entr${r.copied === 1 ? "y" : "ies"} from ${fmtDate(r.from_start!)} – ${fmtDate(r.from_end!)}.`
        : "There’s no earlier saved period to copy from.");
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : "Copy failed"); }
  }

  function discard() {
    setTotalInput(overall ? String(overall.limit_amount) : "");
    setRows(serverRows.map((b) => ({ id: b.id, category: b.category, amount: String(b.limit_amount) })));
    setErr("");
  }

  const [mStart, mEnd] = thisMonthRange();
  const [lStart, lEnd] = last30Range();
  const isThisMonth = start === mStart && end === mEnd;
  const isLast30 = start === lStart && end === lEnd;
  const isWholeMonth = rangeValid && start === monthRange(monthOf(start))[0] && end === monthRange(monthOf(start))[1];
  const hasBudget = (data?.budgets.length ?? 0) > 0;
  const periodKey = `${start}:${end}`;
  const unbudgeted = spending.list.filter((c) => !rows.some((r) => r.category.toLowerCase() === c.category.toLowerCase()));

  const header = (
    <div className="page-head">
      <div>
        <h1 className="page-title">Budget</h1>
        <p className="page-sub">Plan a period, or split a fixed amount in rupees.</p>
      </div>
      {view === "plan" && (
        <div className="page-head-actions">
          {dirty && <span className="pill warn">Unsaved changes</span>}
          {hasBudget && <button className="btn ghost small danger" onClick={clearPeriod}>Clear period</button>}
          <button className="btn primary" onClick={save} disabled={!dirty || saving}>
            {saving ? "Saving…" : "Save budget"}
          </button>
        </div>
      )}
    </div>
  );

  const viewSwitch = (
    <div className="seg" style={{ maxWidth: 320 }} role="group" aria-label="Budget view">
      <button type="button" className={view === "plan" ? "active" : ""} aria-pressed={view === "plan"}
        onClick={() => setView("plan")}>Planner</button>
      <button type="button" className={view === "sim" ? "active" : ""} aria-pressed={view === "sim"}
        onClick={() => setView("sim")}>Simulator</button>
    </div>
  );

  if (view === "sim") {
    return (
      <div className="grid">
        {header}
        {viewSwitch}
        <BudgetSimulator
          actual={spending.list}
          days={rangeValid ? totalDays : 30}
          startTotal={overall ? overall.limit_amount : null}
          startRows={serverRows.map((b) => ({ category: b.category, amount: b.limit_amount }))}
          onUseInPlanner={(simTotal, simRows) => {
            setTotalInput(String(simTotal));
            setRows(simRows.map((r) => ({ id: null, category: r.category, amount: String(r.amount) })));
            setView("plan");
            setNotice("Copied the simulation into the planner — review the split and save it.");
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        />
      </div>
    );
  }

  return (
    <div className="grid">
      {header}
      {viewSwitch}

      {/* Period */}
      <div className="card">
        <div className="page-head" style={{ alignItems: "center" }}>
          <div className="chip-row" role="group" aria-label="Budget period presets">
            <button type="button" className={`chip${isThisMonth ? " active" : ""}`} aria-pressed={isThisMonth}
              onClick={() => { const [a, b] = thisMonthRange(); changePeriod(a, b); }}>This month</button>
            <button type="button" className={`chip${isLast30 ? " active" : ""}`} aria-pressed={isLast30}
              onClick={() => { const [a, b] = last30Range(); changePeriod(a, b); }}>Last 30 days</button>
            <label className={`month-pick${isWholeMonth ? " active" : ""}`}>
              <span>Whole month</span>
              <input type="month" value={isWholeMonth ? monthOf(start) : ""} onChange={(e) => {
                if (!e.target.value) return;
                const [a, b] = monthRange(e.target.value);
                changePeriod(a, b);
              }} aria-label="Set the budget to one whole calendar month" title="Pick any month of any year — e.g. Dec 2026 is 31 days" />
            </label>
          </div>
          <div className="page-head-actions">
            <div className="date-range">
              <input type="date" value={start} onChange={(e) => changePeriod(e.target.value, end)} aria-label="Period start date" />
              <span className="muted">→</span>
              <input type="date" value={end} onChange={(e) => changePeriod(start, e.target.value)} aria-label="Period end date" />
            </div>
            <select
              className="saved-periods-select"
              value={periods.some((p) => `${p.start_date}:${p.end_date}` === periodKey) ? periodKey : ""}
              onChange={(e) => { const [a, b] = e.target.value.split(":"); if (a && b) changePeriod(a, b); }}
              aria-label="Open a saved period">
              <option value="">Saved periods…</option>
              {periods.map((p) => (
                <option key={`${p.start_date}:${p.end_date}`} value={`${p.start_date}:${p.end_date}`}>
                  {fmtDate(p.start_date)} – {fmtDate(p.end_date)}{p.total_limit ? ` · ${fmtMoneyShort(p.total_limit)}` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>
        {!rangeValid ? (
          <p className="alert error" style={{ marginTop: 12 }}>The end date must be on or after the start date.</p>
        ) : (
          <p className="muted" style={{ margin: "12px 0 0" }}>
            <strong style={{ color: "var(--text)" }}>{totalDays} day{totalDays === 1 ? "" : "s"}</strong>
            {" · "}{fmtDate(start)} → {fmtDate(end)}
            {s && s.days_elapsed > 0 && s.days_elapsed < totalDays && <> · day {s.days_elapsed} of {totalDays}</>}
          </p>
        )}
      </div>

      {err && <div className="alert error" role="alert">{err} <button className="btn small" style={{ marginLeft: 8 }} onClick={load}>Reload</button></div>}
      {notice && <div className="alert success" role="status">{notice} <button className="btn small ghost" onClick={() => setNotice("")} aria-label="Dismiss">✕</button></div>}

      {loading && !data ? <Loading /> : data && rangeValid && (
        <div className="grid" style={{ opacity: loading ? 0.55 : 1, transition: "opacity 0.15s ease" }} aria-busy={loading}>
          <div className="card">
            <div className="stat-strip">
              <div>
                <div className="muted">Total limit</div>
                <div className="stat-value">{overall ? fmtMoney(overall.limit_amount) : "—"}</div>
                <div className="muted">{perDay ? `≈ ${fmtMoney(perDay)}/day` : "no cap set"}</div>
              </div>
              <div>
                <div className="muted">Spent</div>
                <div className="stat-value" style={{ color: "var(--red)" }}>{fmtMoney(spentTotal)}</div>
                <div className="muted">{overall ? `${spentPct.toFixed(0)}% of limit` : "in this period"}</div>
              </div>
              <div>
                <div className="muted">{overall && spentTotal > overall.limit_amount ? "Over by" : "Remaining"}</div>
                <div className="stat-value" style={{ color: !overall ? "var(--muted)" : spentTotal > overall.limit_amount ? "var(--red)" : "var(--green)" }}>
                  {overall ? fmtMoney(Math.abs(overall.limit_amount - spentTotal)) : "—"}
                </div>
                <div className="muted">{s && s.days_left > 0 ? `${s.days_left} day${s.days_left === 1 ? "" : "s"} left` : "period finished"}</div>
              </div>
              <div>
                <div className="muted">Allocated</div>
                <div className="stat-value">{fmtMoney(allocSum)}</div>
                <div className="muted">
                  {overAllocated
                    ? <span style={{ color: "var(--red)" }}>{fmtMoney(-(unallocated ?? 0))} over the total</span>
                    : unallocated !== null ? `${fmtMoney(unallocated)} unallocated` : `${rows.length} categories`}
                </div>
              </div>
            </div>
            {overall && (
              <div className="progress" style={{ marginTop: 16 }} role="progressbar" aria-valuenow={Math.round(spentPct)}
                aria-valuemin={0} aria-valuemax={100} aria-label="Share of total limit spent">
                <div style={{ width: `${spentPct}%`, background: spentTotal > overall.limit_amount ? "var(--red)" : "var(--accent)" }} />
              </div>
            )}
          </div>

          {!hasBudget && (
            <div className="card">
              <div className="page-head">
                <div>
                  <h2 style={{ margin: "0 0 4px", fontSize: 18 }}>No budget for this period yet</h2>
                  <p className="muted" style={{ margin: 0 }}>Copy your last saved period, or set a total below and add category slices.</p>
                </div>
                <button className="btn" onClick={copyPrevious}>Copy previous period</button>
              </div>
            </div>
          )}

          <div className="grid cols-2-wide" style={{ alignItems: "start" }}>
            {/* Pie */}
            <div className="card">
              <div className="row row-wrap">
                <h3 style={{ margin: 0 }}>Where it goes</h3>
                <div className="seg" style={{ maxWidth: 210 }} role="group" aria-label="Chart data">
                  <button type="button" className={mode === "allocated" ? "active" : ""} aria-pressed={mode === "allocated"}
                    onClick={() => setMode("allocated")}>Allocated</button>
                  <button type="button" className={mode === "spent" ? "active" : ""} aria-pressed={mode === "spent"}
                    onClick={() => setMode("spent")}>Spent</button>
                </div>
              </div>

              {pieSlices.length === 0 ? (
                <div className="empty" style={{ marginTop: 16 }}>
                  <p style={{ margin: 0 }}>
                    {mode === "allocated" ? "Add slices to see the split." : "Nothing spent in this period yet."}
                  </p>
                </div>
              ) : (
                <>
                  <div className="donut-wrap" style={{ marginTop: 8 }}>
                    <ResponsiveContainer width="100%" height={240}>
                      <PieChart>
                        <Tooltip content={<PieTooltip mode={mode} />} />
                        <Pie data={pieSlices} dataKey="value" nameKey="name" innerRadius={70} outerRadius={104}
                          paddingAngle={2} cornerRadius={6} strokeWidth={0} isAnimationActive={false}>
                          {pieSlices.map((slice) => <Cell key={slice.name} fill={slice.color} />)}
                        </Pie>
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="donut-center">
                      <div>
                        <strong style={{ fontSize: 19 }}>{fmtMoneyShort(mode === "allocated" ? (total > 0 ? total : allocSum) : spentTotal)}</strong>
                        <div className="muted">{mode === "allocated" ? "allocated" : "spent"}</div>
                      </div>
                    </div>
                  </div>
                  <div role="list">
                    {pieSlices.map((slice) => (
                      <div key={slice.name} className="row legend-row" role="listitem">
                        <span style={{ minWidth: 0 }}>
                          <span className="dot" style={{ background: slice.color }} />
                          <strong>{slice.name}</strong>
                          <span className="muted"> · {pieTotal > 0 ? Math.round((slice.value / pieTotal) * 100) : 0}%</span>
                        </span>
                        <span className="muted" style={{ textAlign: "right" }}>
                          <strong style={{ color: "var(--text)" }}>{fmtMoney(slice.value)}</strong>
                          {mode === "allocated" && slice.spent !== undefined && slice.name !== "Unallocated" && (
                            <> · <span style={{ color: (slice.remaining ?? 0) >= 0 ? "var(--green)" : "var(--red)" }}>{fmtMoney(slice.spent)} spent</span></>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Editor */}
            <div className="card">
              <div className="row" style={{ marginBottom: 8 }}>
                <h3 style={{ margin: 0 }}>Total &amp; split</h3>
                <button type="button" className="btn small ghost" onClick={splitEvenly}
                  disabled={rows.length === 0 || !(Number(totalInput) > 0)}
                  title="Divide the total evenly across every slice, down to the paise">
                  Split evenly
                </button>
              </div>

              <label htmlFor="total-limit">Total for these {totalDays} days (₹)</label>
              <input id="total-limit" type="number" min={0} step="0.01" inputMode="decimal" value={totalInput}
                onChange={(e) => setTotalInput(e.target.value)} placeholder="e.g. 30000"
                style={{ fontSize: 18, fontWeight: 700 }} aria-describedby="total-help" />
              <div className="muted" id="total-help" style={{ marginTop: 4 }}>
                {perDay ? `≈ ${fmtMoney(perDay)} per day · exact amounts, down to the paise` : "Leave empty to run category slices without an overall cap."}
              </div>

              <div className="alloc-head alloc-grid" style={{ marginTop: 18 }}>
                <span>Category</span>
                <span className="num">Allocated (₹)</span>
                <span />
              </div>

              {rows.length === 0 && (
                <p className="muted" style={{ padding: "10px 0", borderTop: "1px solid var(--border-soft)" }}>
                  No slices yet — add your first category below.
                </p>
              )}

              {rows.map((r, i) => {
                const allocated = Number(r.amount) || 0;
                const spent = spending.map.get(r.category) ?? 0;
                const pct = allocated > 0 ? Math.min(100, (spent / allocated) * 100) : 0;
                const left = allocated - spent;
                return (
                  <div key={`${r.category}-${i}`} className="alloc-row">
                    <div className="alloc-grid">
                      <div className="alloc-name">
                        <span className="dot" style={{ background: colorFor(r.category) }} />
                        <div style={{ minWidth: 0 }}>
                          <strong>{r.category}</strong>
                          <div className="muted">
                            {fmtMoney(spent)} spent{allocated > 0 && <> · {pct.toFixed(0)}% · {left >= 0
                              ? <span style={{ color: "var(--green)" }}>{fmtMoney(left)} left</span>
                              : <span style={{ color: "var(--red)" }}>{fmtMoney(-left)} over</span>}</>}
                          </div>
                        </div>
                      </div>
                      <div className="alloc-amount">
                        <input type="number" min={0} step="0.01" inputMode="decimal" value={r.amount}
                          onChange={(e) => setRowAmount(i, e.target.value)}
                          aria-label={`Allocation for ${r.category}`} />
                        {unallocated !== null && unallocated > 0 && (
                          <button type="button" className="link-btn" onClick={() => fillRemaining(i)}
                            title={`Give this slice the ${fmtMoney(unallocated)} that is still unallocated`}>
                            Fill rest
                          </button>
                        )}
                      </div>
                      <button type="button" className="btn small ghost" onClick={() => removeRow(i)}
                        aria-label={`Remove ${r.category} from the split`}>✕</button>
                    </div>
                    <div className="alloc-bar" aria-hidden="true">
                      <div style={{ width: `${pct}%`, background: allocated > 0 && spent > allocated ? "var(--red)" : colorFor(r.category) }} />
                    </div>
                  </div>
                );
              })}

              <form className="alloc-add" onSubmit={(e) => { e.preventDefault(); addRow(newCat, newAmt); }}>
                <input list="budget-cats" value={newCat} onChange={(e) => setNewCat(e.target.value)}
                  placeholder="Add category…" aria-label="Category to add" />
                <datalist id="budget-cats">
                  {knownCategories.map((c) => <option key={c} value={c} />)}
                </datalist>
                <input type="number" min={0} step="0.01" inputMode="decimal" value={newAmt}
                  onChange={(e) => setNewAmt(e.target.value)} placeholder="₹" aria-label="Amount for the new category" />
                <button className="btn" type="submit">Add</button>
              </form>

              <div className="row row-wrap" style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--border-soft)" }}>
                <span style={overAllocated ? { color: "var(--red)", fontWeight: 600 } : { color: "var(--muted)", fontSize: 13 }}>
                  {fmtMoney(allocSum)} allocated
                  {unallocated !== null && (overAllocated
                    ? <> · {fmtMoney(-unallocated)} over the total</>
                    : <> · {fmtMoney(unallocated)} unallocated</>)}
                </span>
                <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {dirty && <button className="btn" onClick={discard} disabled={saving}>Discard</button>}
                  <button className="btn primary" onClick={save} disabled={!dirty || saving}>
                    {saving ? "Saving…" : "Save budget"}
                  </button>
                </span>
              </div>
            </div>
          </div>

          <ChartCard
            title="Pace vs plan"
            sub={total > 0
              ? `Cumulative spend against your ${fmtMoney(total)} allowance for the period`
              : "Cumulative spend across the period — set a total to compare against a plan"}
          >
            {spentTotal === 0 && total === 0 ? (
              <div className="empty chart-empty">No spending recorded in this period yet.</div>
            ) : (
              <ResponsiveContainer width="100%" height={250}>
                <ComposedChart data={pace} margin={{ top: 12, right: 12, bottom: 0, left: 4 }}>
                  <defs>
                    <linearGradient id="paceFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.accent} stopOpacity={0.26} />
                      <stop offset="100%" stopColor={C.accent} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
                  <XAxis dataKey="date" tickFormatter={(v: string) => fmtDate(v)} minTickGap={56} {...axisProps} />
                  <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={76} {...axisProps} />
                  <Tooltip content={<MoneyTooltip />} />
                  {total > 0 && <Line isAnimationActive={false} type="monotone" dataKey="plan" name="Even pace" stroke={C.invested} strokeDasharray="5 5" strokeWidth={2} dot={false} />}
                  <Area isAnimationActive={false} type="monotone" dataKey="spend" name="Cumulative spend" stroke={overAllocated ? C.expense : C.accent} strokeWidth={2} fill="url(#paceFill)" />
                  {todayISO() >= start && todayISO() <= end && (
                    <ReferenceLine x={todayISO()} stroke={C.warning} strokeDasharray="4 4"
                      label={{ value: "Today", position: "insideBottomLeft", fill: C.warning, fontSize: 11 }} />
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            )}
            <p className="chart-foot">
              {total > 0
                ? `Spending faster than the dashed line means you’ll run out before ${fmtDate(end)}.`
                : "Add a total limit above to see the even-pace line."}
            </p>
          </ChartCard>

          {unbudgeted.length > 0 && (
            <div className="card">
              <h3 style={{ marginTop: 0 }}>Spending without a slice</h3>
              <p className="muted" style={{ marginTop: 2 }}>Spent in this period but not in the split. Tap to add it, starting just above what you spent.</p>
              <div className="chip-row" style={{ marginTop: 8 }}>
                {unbudgeted.map((c) => (
                  <button key={c.category} type="button" className="chip"
                    onClick={() => addRow(c.category, String(Math.ceil(c.expense / 100) * 100 || 1000))}
                    title={`${fmtMoney(c.expense)} in ${c.count} transaction${Number(c.count) === 1 ? "" : "s"}`}>
                    {c.category} · <strong style={{ color: "var(--red)" }}>{fmtMoney(c.expense)}</strong>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PieTooltip({ active, payload, mode }: any) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as PieSlice;
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{p.name}</div>
      {mode === "allocated" ? (
        <>
          <div className="chart-tooltip-row"><span>Allocated</span><strong>{fmtMoney(p.allocated ?? p.value)}</strong></div>
          {p.name !== "Unallocated" && (
            <>
              <div className="chart-tooltip-row"><span>Spent</span><strong>{fmtMoney(p.spent ?? 0)}</strong></div>
              <div className="chart-tooltip-row"><span>Remaining</span><strong>{fmtMoney(p.remaining ?? 0)}</strong></div>
            </>
          )}
        </>
      ) : (
        <>
          <div className="chart-tooltip-row"><span>Spent</span><strong>{fmtMoney(p.spent ?? p.value)}</strong></div>
          {p.allocated ? <div className="chart-tooltip-row"><span>Allocated</span><strong>{fmtMoney(p.allocated)}</strong></div> : null}
        </>
      )}
    </div>
  );
}
