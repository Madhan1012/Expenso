import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip,
} from "recharts";
import { api, EXPENSE_CATEGORIES, fmtDate, fmtMoney, fmtMoneyShort, type SimPlan } from "../api/client";
import { ChartCard, Donut, Legend, MoneyTooltip } from "../components/charts";
import { axisProps } from "../components/chartUtils";
import { C, CHART_CURSOR, colorFor } from "../theme";
import { useOnReconnected } from "../services/offlineCache";

/**
 * What-if budget simulator: one fixed amount, split in rupees.
 *
 * Allocations are absolute amounts, not percentages: whatever isn't allocated
 * is shown as saving rather than being forced onto the other categories.
 * The working draft only lives in localStorage. Named saved plans are stored
 * separately on the server (budget_sim_plans) and never touch real budgets —
 * the sandbox only becomes a real budget if the total and split are copied
 * into the period planner and saved there.
 */

const STORE_KEY = "expenso.budgetSim.v2";
const DEFAULT_TOTAL = 30000;
const SAVING = "Saving";

interface SimItem { name: string; amount: number }

const DEFAULT_ITEMS: SimItem[] = [
  { name: "Rent", amount: 9000 },
  { name: "Food & Dining", amount: 4000 },
  { name: "Groceries", amount: 3200 },
  { name: "Transport", amount: 2500 },
  { name: "Bills & Utilities", amount: 2500 },
  { name: "Shopping", amount: 1800 },
  { name: "Health", amount: 1500 },
  { name: "Entertainment", amount: 1500 },
];

const round2 = (n: number) => Math.round(n * 100) / 100;
/** Plain editable form: 2500 / 1423.39 — no ₹, no grouping commas. */
const editMoney = (n: number) => (Number.isInteger(round2(n)) ? String(round2(n)) : round2(n).toFixed(2));
const pct = (n: number) => (Number.isInteger(Math.round(n * 10) / 10) ? String(Math.round(n)) : (Math.round(n * 10) / 10).toFixed(1));
const sumOf = (items: SimItem[]) => round2(items.reduce((s, i) => s + i.amount, 0));
const simSig = (total: string | number, items: SimItem[]) =>
  JSON.stringify([Number(total) || 0, items.map((i) => [i.name, round2(i.amount)])]);
const planItems = (p: SimPlan): SimItem[] =>
  p.allocations
    .filter((a) => a && typeof a.category === "string" && Number.isFinite(Number(a.amount)))
    .map((a) => ({ name: String(a.category), amount: Math.max(0, round2(Number(a.amount))) }));

/** Split a rupee total into n parts to the paise, remainder cents first. */
function evenParts(total: number, n: number): number[] {
  if (n <= 0) return [];
  const cents = Math.round(Math.max(0, total) * 100);
  const base = Math.floor(cents / n);
  const extra = cents - base * n;
  return Array.from({ length: n }, (_, i) => (base + (i < extra ? 1 : 0)) / 100);
}

/** Scale amounts down proportionally when the envelope shrinks below them. */
function fitToTotal(items: SimItem[], total: number): SimItem[] {
  if (!(total > 0)) return items;
  const sum = items.reduce((s, i) => s + i.amount, 0);
  if (sum <= total + 1e-9 || sum <= 0) return items;
  const cents = Math.round(Math.max(0, total) * 100);
  const raw = items.map((i) => (cents * i.amount) / sum);
  const base = raw.map((n) => Math.floor(n));
  let left = cents - base.reduce((s, n) => s + n, 0);
  const order = raw.map((n, i) => ({ i, frac: n - Math.floor(n) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; left > 0 && order.length; k += 1, left -= 1) base[order[k % order.length].i] += 1;
  return items.map((item, i) => ({ ...item, amount: base[i] / 100 }));
}

/**
 * Rupee text entry for one category.
 *
 * A local draft lets partial values ("", "12.") sit in the box while valid
 * amounts commit live. Values above what's still available in the envelope
 * clamp immediately so allocations can never overrun the fixed amount.
 */
function MoneyInput({ name, amount, max, onCommit }: {
  name: string;
  amount: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // Drop a stale draft when the amount changes elsewhere (Reset, Split evenly,
  // the slider, or the envelope shrinking).
  const lastCommitted = useRef(amount);

  useEffect(() => {
    if (amount !== lastCommitted.current) {
      lastCommitted.current = amount;
      setDraft(null);
    }
  }, [amount]);

  return (
    <span className="sim-amt">
      <span aria-hidden="true">₹</span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={draft ?? editMoney(amount)}
        placeholder="0"
        aria-label={`Amount allocated to ${name}`}
        title="Type a rupee amount — the split can’t go past the fixed amount"
        onFocus={(e) => { setDraft(editMoney(amount)); e.currentTarget.select(); }}
        onChange={(e) => {
          // Rupee signs and grouping commas are tolerated but not echoed back.
          const cleaned = e.target.value.replace(/[₹,\s]/g, "").trim();
          setDraft(cleaned);
          if (cleaned === "") return;
          const n = Number(cleaned);
          if (!Number.isFinite(n)) return;
          const clamped = round2(Math.min(max, Math.max(0, n)));
          lastCommitted.current = clamped;
          onCommit(clamped);
          if (Math.abs(clamped - n) > 1e-9) setDraft(editMoney(clamped));
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
        }}
      />
    </span>
  );
}

interface Seed { total: string; items: SimItem[] }

function seed(
  startTotal: number | null,
  startRows: { category: string; amount: number }[],
): Seed {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as { total?: string | number; items?: SimItem[] };
      const items = Array.isArray(saved.items)
        ? saved.items
          .filter((i) => i && typeof i.name === "string" && Number.isFinite(Number(i.amount)))
          .map((i) => ({ name: String(i.name), amount: Math.max(0, round2(Number(i.amount))) }))
        : [];
      const total = Math.max(0, Number(saved.total ?? DEFAULT_TOTAL) || 0);
      if (items.length) return { total: String(saved.total ?? DEFAULT_TOTAL), items: fitToTotal(items, total) };
    }
  } catch {
    /* corrupt storage — fall through to the defaults */
  }
  if (startTotal && startTotal > 0 && startRows.length) {
    return {
      total: String(startTotal),
      items: fitToTotal(
        startRows.map((r) => ({ name: r.category, amount: Math.max(0, round2(r.amount)) })),
        startTotal,
      ),
    };
  }
  const total = startTotal && startTotal > 0 ? startTotal : DEFAULT_TOTAL;
  return { total: String(total), items: fitToTotal(DEFAULT_ITEMS.map((i) => ({ ...i })), total) };
}

export default function BudgetSimulator({
  actual, days, startTotal, startRows, onUseInPlanner,
}: {
  actual: { category: string; expense: number }[];
  days: number;
  startTotal: number | null;
  startRows: { category: string; amount: number }[];
  onUseInPlanner: (total: number, rows: { category: string; amount: number }[]) => void;
}) {
  const [firstSeed] = useState(() => seed(startTotal, startRows));
  const [totalInput, setTotalInput] = useState(firstSeed.total);
  const [items, setItems] = useState<SimItem[]>(firstSeed.items);
  const [newCat, setNewCat] = useState("");
  const [plans, setPlans] = useState<SimPlan[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansErr, setPlansErr] = useState("");
  const [planNotice, setPlanNotice] = useState("");
  const [planName, setPlanName] = useState("");
  const [activePlanId, setActivePlanId] = useState<number | null>(null);
  const [activeSig, setActiveSig] = useState<string | null>(null);
  const [savingPlan, setSavingPlan] = useState(false);
  const initialSig = simSig(firstSeed.total, firstSeed.items);

  const loadPlans = useCallback(async () => {
    setPlansLoading(true);
    setPlansErr("");
    try {
      setPlans(await api.simPlans());
    } catch (e) {
      setPlansErr(e instanceof Error ? e.message : "Couldn’t load saved simulator plans");
    } finally {
      setPlansLoading(false);
    }
  }, []);

  useEffect(() => { void loadPlans(); }, [loadPlans]);
  useOnReconnected(loadPlans);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ total: totalInput, items }));
    } catch {
      /* private mode — simulation just won't persist */
    }
  }, [totalInput, items]);

  const total = Math.max(0, round2(Number(totalInput) || 0));
  const span = Math.max(1, days);
  const allocated = sumOf(items);
  const saving = Math.max(0, round2(total - allocated));
  const over = total > 0 ? Math.max(0, round2(allocated - total)) : 0;
  const savingPct = total > 0 ? (saving / total) * 100 : 0;

  const rows = useMemo(
    () => items.map((i) => ({ ...i, share: total > 0 ? (i.amount / total) * 100 : 0 })),
    [items, total],
  );

  const actualMap = useMemo(
    () => new Map(actual.filter((a) => a.expense > 0).map((a) => [a.category, a.expense])),
    [actual],
  );
  const actualTotal = useMemo(() => [...actualMap.values()].reduce((s, v) => s + v, 0), [actualMap]);

  const compare = useMemo(() => {
    const names = new Set<string>([...items.map((i) => i.name), ...actualMap.keys()]);
    const planned = new Map(items.map((i) => [i.name, i.amount]));
    return [...names]
      .map((name) => ({ name, planned: planned.get(name) ?? 0, actual: actualMap.get(name) ?? 0 }))
      .sort((a, b) => Math.max(b.planned, b.actual) - Math.max(a.planned, a.actual))
      .slice(0, 12);
  }, [items, actualMap]);

  const available = EXPENSE_CATEGORIES.filter(
    (c) => !items.some((i) => i.name.toLowerCase() === c.toLowerCase()),
  );

  const daily = total > 0 ? total / span : 0;
  const weekly = daily * 7;
  const biggest = items.reduce<{ name: string; amount: number } | null>(
    (best, i) => (i.amount > 0 && (!best || i.amount > best.amount) ? { name: i.name, amount: i.amount } : best),
    null,
  );

  const donut = [
    ...items
      .filter((i) => i.amount > 0)
      .map((i) => ({ name: i.name, value: i.amount, color: colorFor(i.name) })),
    ...(saving > 0
      ? [{ name: SAVING, value: saving, color: C.income, note: "not allocated yet" }]
      : []),
  ];

  const legend = [
    ...items
      .filter((i) => i.amount > 0)
      .map((i) => ({ name: i.name, value: i.amount, color: colorFor(i.name) })),
    ...(saving > 0
      ? [{ name: SAVING, value: saving, color: C.income, note: <span className="sim-saving-note">unallocated</span> }]
      : []),
  ];

  const envelopeLabel = [
    ...items.filter((i) => i.amount > 0).map((i) => `${i.name} ${fmtMoney(i.amount)}`),
    ...(saving > 0 ? [`${SAVING} ${fmtMoney(saving)}`] : []),
  ].join(", ");

  /** Keep allocations inside the envelope: the free amount is the hard cap. */
  function setAmount(index: number, raw: number) {
    setItems((cur) => {
      const others = cur.reduce((s, item, i) => (i === index ? s : s + item.amount), 0);
      // While over the envelope a slice can hold or shrink, never grow — the
      // gap is fixed by trimming, not by bumping a row to its free headroom.
      const max = Math.max(cur[index].amount, round2(total - others));
      const value = Math.min(max, Math.max(0, round2(raw)));
      return cur.map((item, i) => (i === index ? { ...item, amount: value } : item));
    });
  }

  function changeTotal(next: string) {
    // Lowering the envelope never rewrites the slices — the gap shows up as
    // "over envelope" so it stays an explicit choice.
    setTotalInput(next);
  }

  function addCategory(name: string) {
    const c = name.trim();
    if (!c) return;
    if (items.some((i) => i.name.toLowerCase() === c.toLowerCase())) { setNewCat(""); return; }
    setItems((cur) => [...cur, { name: c, amount: 0 }]);
    setNewCat("");
  }

  function removeCategory(name: string) {
    setItems((cur) => cur.filter((i) => i.name !== name));
  }

  function splitEvenly() {
    if (!items.length) return;
    const parts = evenParts(total, items.length);
    setItems((cur) => cur.map((item, i) => ({ ...item, amount: parts[i] })));
  }

  function useActual() {
    if (!(actualTotal > 0)) return;
    // Seed from real rupee amounts, not proportions of the envelope, so a
    // spend-under-target shows the leftover as saving. Only when the real
    // spending itself is over the envelope do the slices scale down to fit.
    const extra = [...actualMap.entries()].filter(([name]) => !items.some((i) => i.name === name));
    const all = [...items, ...extra.map(([name]) => ({ name, amount: 0 }))];
    const seeded = all.map((item) => ({ ...item, amount: round2(actualMap.get(item.name) ?? 0) }));
    setItems(fitToTotal(seeded, total));
  }

  function reset() {
    const nextTotal = startTotal && startTotal > 0 ? startTotal : DEFAULT_TOTAL;
    setTotalInput(String(nextTotal));
    setItems(fitToTotal(DEFAULT_ITEMS.map((i) => ({ ...i })), nextTotal));
    setActivePlanId(null);
    setActiveSig(null);
    setPlanName("");
    setPlanNotice("");
  }

  const canUse = total > 0 && over === 0 && items.some((i) => i.amount > 0);

  const currentSig = simSig(totalInput, items);
  const baselineSig = activePlanId !== null && activeSig !== null ? activeSig : initialSig;
  const dirtySim = currentSig !== baselineSig;
  const sameNamePlan = plans.find((p) => p.name.toLowerCase() === planName.trim().toLowerCase()) ?? null;
  const canSavePlan = total > 0 && items.some((i) => i.amount > 0) && Boolean(planName.trim()) && !savingPlan;

  async function savePlan() {
    const name = planName.trim();
    if (!name || !(total > 0) || !items.some((i) => i.amount > 0)) return;
    if (sameNamePlan && sameNamePlan.id !== activePlanId && !confirm(`Overwrite the saved simulator plan “${sameNamePlan.name}”?`)) return;
    const payload = { name, total, allocations: items.map((i) => ({ category: i.name, amount: round2(i.amount) })) };
    setSavingPlan(true);
    setPlansErr("");
    setPlanNotice("");
    try {
      const saved = sameNamePlan
        ? await api.updateSimPlan(sameNamePlan.id, payload)
        : await api.createSimPlan(payload);
      setPlans((cur) => [saved, ...cur.filter((p) => p.id !== saved.id)]);
      setActivePlanId(saved.id);
      setActiveSig(simSig(saved.total, planItems(saved)));
      setPlanName(saved.name);
      setPlanNotice(`Saved “${saved.name}” to your simulator plans — your real budget is unchanged.`);
    } catch (e) {
      setPlansErr(e instanceof Error ? e.message : "Couldn’t save this plan");
    } finally {
      setSavingPlan(false);
    }
  }

  function loadPlan(plan: SimPlan) {
    if (dirtySim && !confirm("Discard your unsaved simulator edits and load this plan instead?")) return;
    const loaded = planItems(plan);
    setTotalInput(String(plan.total));
    setItems(loaded);
    setActivePlanId(plan.id);
    setActiveSig(simSig(plan.total, loaded));
    setPlanName(plan.name);
    setPlansErr("");
    setPlanNotice(`Loaded “${plan.name}”. Edit freely — save to update it, or use it in the planner.`);
  }

  async function deletePlan(plan: SimPlan) {
    if (!confirm(`Delete the saved simulator plan “${plan.name}”? Your real budget is not affected.`)) return;
    setPlansErr("");
    setPlanNotice("");
    try {
      await api.deleteSimPlan(plan.id);
      setPlans((cur) => cur.filter((p) => p.id !== plan.id));
      if (activePlanId === plan.id) {
        setActivePlanId(null);
        setActiveSig(null);
        setPlanName("");
      }
      setPlanNotice(`Deleted “${plan.name}”.`);
    } catch (e) {
      setPlansErr(e instanceof Error ? e.message : "Couldn’t delete this plan");
    }
  }

  function usePlanInPlanner(plan: SimPlan) {
    onUseInPlanner(
      plan.total,
      plan.allocations.filter((a) => a.amount > 0).map((a) => ({ category: a.category, amount: a.amount })),
    );
  }

  return (
    <div className="grid">
      {/* The fixed amount */}
      <div className="card">
        <div className="page-head" style={{ alignItems: "flex-start" }}>
          <div>
            <h3 style={{ margin: 0 }}>Fixed amount</h3>
            <p className="muted" style={{ margin: "2px 0 0" }}>
              Pick one envelope for the period, then split it in rupees. Anything you don’t allocate stays as {SAVING.toLowerCase()}.
            </p>
          </div>
          <div className="chip-row" role="group" aria-label="Quick fixed amounts">
            {[10000, 25000, 50000, 100000].map((v) => (
              <button key={v} type="button" className={`chip${total === v ? " active" : ""}`} aria-pressed={total === v}
                onClick={() => changeTotal(String(v))}>{fmtMoneyShort(v)}</button>
            ))}
          </div>
        </div>

        <label htmlFor="sim-total" style={{ marginTop: 14 }}>Amount for these {span} days (₹)</label>
        <div className="sim-total">
          <span aria-hidden="true">₹</span>
          <input id="sim-total" type="number" min={0} step="0.01" inputMode="decimal"
            value={totalInput} onChange={(e) => setTotalInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            placeholder="30000" />
        </div>

        <div className="stat-strip" style={{ marginTop: 16 }}>
          <div>
            <div className="muted">Per day</div>
            <div className="stat-value">{total > 0 ? fmtMoney(daily) : "—"}</div>
            <div className="muted">evenly across {span} days</div>
          </div>
          <div>
            <div className="muted">Per week</div>
            <div className="stat-value">{total > 0 ? fmtMoney(weekly) : "—"}</div>
            <div className="muted">if you spend at the same pace</div>
          </div>
          <div>
            <div className="muted">Largest slice</div>
            <div className="stat-value">{biggest ? fmtMoney(biggest.amount) : "—"}</div>
            <div className="muted">{biggest ? biggest.name : "nothing allocated"}</div>
          </div>
          <div>
            <div className="muted">{over > 0 ? "Over envelope" : SAVING}</div>
            <div className="stat-value" style={{ color: over > 0 ? "var(--red)" : saving > 0 ? "var(--green)" : "var(--muted)" }}>
              {fmtMoney(over > 0 ? -over : saving)}
            </div>
            <div className="muted">
              {over > 0
                ? "trim a slice or raise the fixed amount"
                : saving > 0
                  ? `${pct(savingPct)}% not allocated · ${items.filter((i) => i.amount > 0).length} categories`
                  : `fully allocated · ${items.filter((i) => i.amount > 0).length} categories`}
            </div>
          </div>
        </div>

        {donut.length > 0 && (
          <>
            <div className="stacked-bar" role="img" aria-label={`Envelope split: ${envelopeLabel}`}>
              {items.filter((i) => i.amount > 0).map((i) => (
                <div key={i.name} title={`${i.name} · ${fmtMoney(i.amount)}`}
                  style={{ width: `${(i.amount / Math.max(total, allocated)) * 100}%`, background: colorFor(i.name) }} />
              ))}
              {saving > 0 && (
                <div title={`${SAVING} · ${fmtMoney(saving)}`}
                  style={{ width: `${(saving / total) * 100}%`, background: C.income }} />
              )}
            </div>
            <p className="muted" style={{ margin: "8px 0 0", fontSize: 12 }}>
              {fmtMoney(allocated)} allocated
              {over > 0
                ? <span style={{ color: "var(--red)" }}> · {fmtMoney(over)} over the envelope</span>
                : saving > 0
                  ? ` · ${fmtMoney(saving)} left as ${SAVING.toLowerCase()}`
                  : " · nothing left to save"}
            </p>
          </>
        )}
      </div>

      <div className="grid cols-2-wide" style={{ alignItems: "start" }}>
        {/* Allocation editor */}
        <div className="card">
          <div className="page-head" style={{ alignItems: "center" }}>
            <h3 style={{ margin: 0 }}>Split the envelope</h3>
            <div className="chip-row">
              <button type="button" className="chip" onClick={splitEvenly} disabled={!items.length}
                title="Divide the whole envelope equally across every category">Split evenly</button>
              <button type="button" className="chip" onClick={useActual} disabled={!(actualTotal > 0)}
                title={actualTotal > 0 ? "Copy what you actually spent in this period" : "No spending recorded in this period"}>
                Use actual spend
              </button>
              <button type="button" className="chip" onClick={reset} title="Back to the starting split">Reset</button>
            </div>
          </div>
          <p className="muted" style={{ margin: "6px 0 0" }}>
            Type a rupee amount in the table — the other rows stay put, and anything unallocated becomes {SAVING.toLowerCase()}.
          </p>

          {items.length === 0 ? (
            <p className="muted" style={{ padding: "12px 0 0" }}>No categories yet — add one below.</p>
          ) : (
            <div style={{ overflowX: "auto", marginTop: 10 }}>
              <table className="sim-table">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th className="num">Amount (₹)</th>
                    <th className="num">Share</th>
                    {actualTotal > 0 && <th className="num">Spent</th>}
                    <th aria-label="Remove" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p, i) => {
                    const others = round2(allocated - p.amount);
                    const free = Math.max(0, round2(total - others));
                    // While over the envelope a slice can only shrink, so its
                    // box tops out at the current amount instead of jumping to zero.
                    const max = Math.max(p.amount, free);
                    const spent = actualMap.get(p.name) ?? 0;
                    return (
                      <tr key={p.name}>
                        <td>
                          <span className="sim-name">
                            <span className="dot" style={{ background: colorFor(p.name) }} />
                            <strong>{p.name}</strong>
                          </span>
                        </td>
                        <td className="num">
                          <MoneyInput name={p.name} amount={p.amount} max={max}
                            onCommit={(value) => setAmount(i, value)} />
                        </td>
                        <td className="num sim-share">{pct(p.share)}%</td>
                        {actualTotal > 0 && (
                          <td className="num muted">{spent > 0 ? fmtMoney(spent) : "—"}</td>
                        )}
                        <td className="num">
                          <button type="button" className="btn small ghost" onClick={() => removeCategory(p.name)}
                            aria-label={`Remove ${p.name}`}>✕</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td>
                      <span className="sim-name">
                        <span className="dot" style={{ background: over > 0 ? "var(--red)" : C.income }} />
                        <strong style={over > 0 ? { color: "var(--red)" } : undefined}>
                          {over > 0 ? "Over envelope" : SAVING}
                        </strong>
                      </span>
                    </td>
                    <td className="num" style={over > 0 ? { color: "var(--red)" } : undefined}>
                      {fmtMoney(over > 0 ? over : saving)}
                    </td>
                    <td className="num muted">
                      {pct(over > 0 ? (over / Math.max(total, allocated)) * 100 : savingPct)}%
                    </td>
                    {actualTotal > 0 && <td />}
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          <form className="sim-add" onSubmit={(e) => { e.preventDefault(); addCategory(newCat); }}>
            <input list="sim-cats" value={newCat} onChange={(e) => setNewCat(e.target.value)}
              placeholder="Add a category…" aria-label="Category to add to the simulation" />
            <datalist id="sim-cats">
              {available.map((c) => <option key={c} value={c} />)}
            </datalist>
            <button className="btn" type="submit" disabled={!newCat.trim()}>Add</button>
          </form>
        </div>

        {/* Donut */}
        <div className="card">
          <h3>Where it goes</h3>
          <p className="chart-sub">The fixed amount, split by category — leftover money becomes {SAVING.toLowerCase()}</p>
          <Donut data={donut} height={250}
            centerValue={fmtMoney(over > 0 ? allocated : total)}
            centerLabel={over > 0 ? `allocated · ${fmtMoney(over)} over` : `over ${span} days`}
            emptyText="Set an amount and allocate a slice to see the split." />
          <Legend items={legend} />
        </div>
      </div>

      {/* Simulated vs real spending */}
      {actualTotal > 0 && (
        <ChartCard
          title="Simulated vs actual"
          sub={`Your allocation next to what you really spent in the selected ${span}-day period`}
          actions={(
            <div className="sim-key">
              <span><span className="dot" style={{ background: C.accent }} />Planned</span>
              <span><span className="dot" style={{ background: C.neutral }} />Actual</span>
            </div>
          )}
        >
          <ResponsiveContainer width="100%" height={Math.max(220, compare.length * 44)}>
            <BarChart data={compare} layout="vertical" barGap={3}
              margin={{ top: 6, right: 16, bottom: 0, left: 4 }}>
              <XAxis type="number" tickFormatter={(v: number) => fmtMoneyShort(v)} {...axisProps} />
              <YAxis type="category" dataKey="name" width={116} {...axisProps} />
              <Tooltip content={<MoneyTooltip />} cursor={{ fill: CHART_CURSOR }} />
              <Bar isAnimationActive={false} dataKey="planned" name="Planned" fill={C.accent} barSize={9} radius={[0, 4, 4, 0]} />
              <Bar isAnimationActive={false} dataKey="actual" name="Actual" fill={C.neutral} barSize={9} radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
          <p className="chart-foot">
            {total >= actualTotal
              ? `Your envelope is ${fmtMoney(total - actualTotal)} above what you actually spent — the gap is yours to save or reallocate.`
              : `Your envelope is ${fmtMoney(actualTotal - total)} below what you actually spent — trim the biggest gaps above.`}
          </p>
        </ChartCard>
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Save this simulation</h3>
        <p className="muted" style={{ margin: "2px 0 0" }}>
          Two separate choices: save the split as a named <strong style={{ color: "var(--text)" }}>simulator plan</strong> to
          reopen later, or copy it into the planner as your real budget. Simulator plans never change your saved
          budgets, spending or reports.
        </p>

        {plansErr && (
          <div className="alert error" role="alert" style={{ marginTop: 12 }}>
            {plansErr}{" "}
            <button className="btn small" style={{ marginLeft: 8 }} onClick={() => void loadPlans()}>Retry</button>
          </div>
        )}
        {planNotice && (
          <div className="alert success" role="status" style={{ marginTop: 12 }}>
            {planNotice}{" "}
            <button className="btn small ghost" onClick={() => setPlanNotice("")} aria-label="Dismiss">✕</button>
          </div>
        )}

        <form className="sim-plan-save" onSubmit={(e) => { e.preventDefault(); void savePlan(); }}>
          <input value={planName} onChange={(e) => setPlanName(e.target.value)}
            placeholder="Name this plan — e.g. Lean month, Festive splurge…"
            aria-label="Name for the simulator plan" maxLength={80} />
          <button className="btn primary" type="submit" disabled={!canSavePlan}
            title={!planName.trim() ? "Name the plan first" : total <= 0 ? "Set a fixed amount first" : undefined}>
            {savingPlan ? "Saving…" : sameNamePlan && sameNamePlan.id === activePlanId ? "Update saved plan" : sameNamePlan ? "Overwrite saved plan" : "Save to simulator"}
          </button>
        </form>
        <p className="muted" style={{ margin: "6px 0 0", fontSize: 12 }}>
          {activePlanId !== null
            ? dirtySim
              ? "You’ve edited the loaded plan — save to update it, or pick another name to save a copy."
              : "Loaded plan matches its saved copy."
            : "Give it a name to save it here, ready to load again anytime."}
          {sameNamePlan && activePlanId !== sameNamePlan.id && " Saving will ask before overwriting the plan with this name."}
        </p>

        <div style={{ marginTop: 14 }}>
          <div className="row" style={{ alignItems: "center" }}>
            <strong style={{ fontSize: 14 }}>Saved simulator plans</strong>
            {plans.length > 0 && <span className="pill grey">{plans.length}</span>}
          </div>
          {plansLoading ? (
            <p className="muted" style={{ margin: "8px 0 0" }}>Loading saved plans…</p>
          ) : plans.length === 0 ? (
            <p className="muted" style={{ margin: "8px 0 0" }}>
              None yet — name the split above and save it. It stays in the simulator until you choose <em>Use in planner</em>.
            </p>
          ) : (
            <div className="sim-plan-list">
              {plans.map((plan) => {
                const loaded = planItems(plan);
                const planAllocated = sumOf(loaded);
                const planSaving = round2(plan.total - planAllocated);
                const isActive = activePlanId === plan.id;
                return (
                  <div key={plan.id} className="sim-plan-row">
                    <div className="sim-plan-main">
                      <strong>
                        {plan.name}
                        {isActive && (
                          <span className={`pill ${dirtySim ? "warn" : "accent"}`} style={{ marginLeft: 8 }}>
                            {dirtySim ? "Loaded · edited" : "Loaded"}
                          </span>
                        )}
                      </strong>
                      <span className="muted">
                        {fmtMoney(plan.total)} · {fmtMoney(planAllocated)} allocated
                        {planSaving > 0 ? ` · ${fmtMoney(planSaving)} saving` : planSaving < 0 ? ` · ${fmtMoney(-planSaving)} over` : " · fully allocated"}
                        {" · "}{loaded.length} categor{loaded.length === 1 ? "y" : "ies"}
                        {plan.updated_at ? ` · updated ${fmtDate(plan.updated_at.slice(0, 10))}` : ""}
                      </span>
                    </div>
                    <div className="sim-plan-actions">
                      <button type="button" className="btn small" onClick={() => loadPlan(plan)}
                        disabled={isActive && !dirtySim} title={isActive && !dirtySim ? "This plan is already loaded" : undefined}>
                        Load
                      </button>
                      <button type="button" className="btn small ghost" onClick={() => usePlanInPlanner(plan)}
                        title="Copy this plan into the planner — still unsaved until you save the budget there">
                        Use in planner
                      </button>
                      <button type="button" className="btn small ghost danger" onClick={() => void deletePlan(plan)}
                        aria-label={`Delete saved plan ${plan.name}`}>✕</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="row row-wrap" style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid var(--border-soft)", alignItems: "center" }}>
          <span className="muted" style={{ fontSize: 13 }}>
            Or make this split your real budget — it lands in the planner unsaved, for you to review and save.
          </span>
          <button className="btn primary" disabled={!canUse}
            title={over > 0 ? "Bring the split within the fixed amount first" : undefined}
            onClick={() => onUseInPlanner(
              total,
              items.filter((i) => i.amount > 0).map((i) => ({ category: i.name, amount: i.amount })),
            )}>
            Use in planner
          </button>
        </div>
      </div>
    </div>
  );
}
