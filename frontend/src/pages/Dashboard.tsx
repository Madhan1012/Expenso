import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  ResponsiveContainer, ComposedChart, Bar, Line, AreaChart, Area,
  XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine,
} from "recharts";
import {
  api, fmtDate, fmtMoney, fmtMoneyShort, recentMonths, toISODate, todayISO,
  type Overview, type Recurring, type Deadline, type Loan, type Report,
} from "../api/client";
import { Loading } from "../components/Layout";
import TransactionModal from "../components/TransactionModal";
import { ChartCard, Donut, Legend, MoneyTooltip } from "../components/charts";
import { axisProps, topWithOther } from "../components/chartUtils";
import { C, colorFor, CHART_CURSOR } from "../theme";
import { useOnReconnected } from "../services/offlineCache";

const BUDGET_SETTING = "monthly_budget";
const LEGACY_BUDGET_KEY = "expenso_monthly_budget"; // pre-DB storage, migrated once then removed

export default function Dashboard() {
  const [data, setData] = useState<Overview | null>(null);
  const [rec, setRec] = useState<Recurring[]>([]);
  const [deadlines, setDeadlines] = useState<Deadline[]>([]);
  const [modal, setModal] = useState(false);
  const [modalKind, setModalKind] = useState("expense");
  const [err, setErr] = useState("");
  const [loans, setLoans] = useState<Loan[]>([]);
  const [monthSpent, setMonthSpent] = useState(0);
  const [monthIncome, setMonthIncome] = useState(0);
  const [budget, setBudget] = useState(0);
  const [budgetInput, setBudgetInput] = useState("");
  const [budgetErr, setBudgetErr] = useState("");
  const [budgetSaving, setBudgetSaving] = useState(false);
  const [flow, setFlow] = useState<Report | null>(null);
  const [monthReport, setMonthReport] = useState<Report | null>(null);


  const load = useCallback(async () => {
    setErr("");
    try {
      const now = new Date();
      const monthStart = toISODate(new Date(now.getFullYear(), now.getMonth(), 1));
      const flowStart = toISODate(new Date(now.getFullYear(), now.getMonth() - 5, 1));
      const today = toISODate(now);
      const [o, r, d, spent, earned, settings, loanData, flowData, monthData] = await Promise.all([
        api.overview(), api.upcomingRecurring(), api.deadlines(),
        api.transactions(`?kind=expense&start=${monthStart}&end=${today}&limit=2000`),
        api.transactions(`?kind=income&start=${monthStart}&end=${today}&limit=2000`),
        api.settings(),
        api.loans(),
        api.report("all", flowStart, today),
        api.report("all", monthStart, today),
      ]);
      setLoans(loanData.loans);
      setFlow(flowData);
      setMonthReport(monthData);
      let dbBudget = Number(settings[BUDGET_SETTING]) || 0;
      // One-time migration: a budget saved in the old browser storage moves into the DB.
      const legacy = Number(localStorage.getItem(LEGACY_BUDGET_KEY)) || 0;
      if (legacy > 0) {
        localStorage.removeItem(LEGACY_BUDGET_KEY);
        if (!dbBudget) {
          try {
            await api.setSetting(BUDGET_SETTING, String(legacy));
            dbBudget = legacy;
          } catch { /* keep showing 0; user can re-set it */ }
        }
      }
      setBudget(dbBudget);
      setData(o); setRec(r); setDeadlines(d.filter((x) => !x.done).slice(0, 8));
      setMonthSpent(spent.reduce((s, t) => s + t.amount, 0));
      setMonthIncome(earned.reduce((s, t) => s + t.amount, 0));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load dashboard");
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useOnReconnected(load);

  async function saveBudget() {
    const v = Number(budgetInput);
    if (!(v > 0)) return;
    setBudgetErr("");
    setBudgetSaving(true);
    try {
      await api.setSetting(BUDGET_SETTING, String(v));
      setBudget(v);
      setBudgetInput("");
    } catch (e) {
      setBudgetErr(e instanceof Error ? e.message : "Failed to save budget");
    } finally { setBudgetSaving(false); }
  }

  async function clearBudget() {
    setBudgetErr("");
    setBudgetSaving(true);
    try {
      await api.deleteSetting(BUDGET_SETTING).catch(() => {});
      setBudget(0);
      setBudgetInput("");
    } catch (e) {
      setBudgetErr(e instanceof Error ? e.message : "Failed to clear budget");
    } finally { setBudgetSaving(false); }
  }

  if (err && !data) {
    return (
      <div className="empty">
        <p style={{ margin: "0 0 12px" }}>Couldn’t reach the server. Make sure the backend is running, then try again.<br /><span className="muted">{err}</span></p>
        <button className="btn primary" onClick={load}>Retry</button>
      </div>
    );
  }
  if (!data) return <Loading />;
  const budgetPct = budget > 0 ? Math.min(100, Math.round((monthSpent / budget) * 100)) : 0;
  const activeLoans = loans.filter((l) => !l.settled);
  const pendingTotal = activeLoans.reduce((s, l) => s + l.pending, 0);
  const subscriptions = rec.filter((r) => (r.category ?? "").toLowerCase() === "subscription");
  const today = todayISO();

  // Cash flow for the last six months, derived from one report request.
  const months = recentMonths(6).map((m) => ({ ...m, income: 0, expense: 0 }));
  flow?.daily.forEach((d) => {
    const bucket = months.find((m) => m.key === d.date.slice(0, 7));
    if (bucket) {
      bucket.income += d.income;
      bucket.expense += d.expense;
    }
  });
  const cashFlow = months.map((m) => ({ ...m, net: m.income - m.expense }));

  const categorySlices = topWithOther(
    (monthReport?.by_category ?? []).filter((c) => c.expense > 0),
    6, (c) => c.category, (c) => c.expense,
  ).map((s) => ({ ...s, color: s.name === "Other categories" ? C.neutral : colorFor(s.name) }));
  const monthCatsTotal = categorySlices.reduce((sum, s) => sum + s.value, 0);
  const trend = flow?.daily ?? [];
  const hasFlowData = cashFlow.some((m) => m.income > 0 || m.expense > 0);

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">Dashboard</h1>
          <p className="page-sub">Your money at a glance — amounts in ₹.</p>
        </div>
        <div className="page-head-actions page-actions-mobile">
          <button className="btn" onClick={() => { setModalKind("expense"); setModal(true); }}>− Add expense</button>
          <button className="btn primary" onClick={() => { setModalKind("income"); setModal(true); }}>+ Add money</button>
        </div>
      </div>
      {err && <div className="alert error">Some data may be stale: {err}</div>}

      <div className="grid cols-3 kpi-grid">
        <div className="card"><h3>Total balance</h3><div className="big">{fmtMoney(data.total_balance)}</div>
          <div className="muted">{data.accounts.length} account(s)</div></div>
        <div className="card hover"><h3>Total income</h3><div className="big" style={{ color: "var(--green)" }}>{fmtMoney(data.total_income)}</div>
          <div className="muted">Across all time</div></div>
        <div className="card hover"><h3>Total expenses</h3><div className="big" style={{ color: "var(--red)" }}>{fmtMoney(data.total_expense)}</div>
          <div className="muted">Net {fmtMoney(data.net)}</div></div>
      </div>

      <div className="grid cols-2" style={{ alignItems: "stretch" }}>
        <ChartCard
          title="Cash flow"
          sub="Income vs spending, last 6 months"
          actions={<span className="pill grey">{fmtMoneyShort(cashFlow.reduce((s, m) => s + m.net, 0))} net</span>}
        >
          {!hasFlowData ? <div className="empty chart-empty">No transactions in the last 6 months yet.</div> : (
            <ResponsiveContainer width="100%" height={250}>
              <ComposedChart data={cashFlow} margin={{ top: 12, right: 12, bottom: 0, left: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
                <XAxis dataKey="label" {...axisProps} />
                <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={72} {...axisProps} />
                <Tooltip content={<MoneyTooltip />} cursor={{ fill: CHART_CURSOR }} />
                <ReferenceLine y={0} stroke="var(--border)" />
                <Bar isAnimationActive={false} dataKey="income" name="Income" fill={C.income} radius={[5, 5, 0, 0]} maxBarSize={26} />
                <Bar isAnimationActive={false} dataKey="expense" name="Spending" fill={C.expense} radius={[5, 5, 0, 0]} maxBarSize={26} />
                <Line isAnimationActive={false} type="monotone" dataKey="net" name="Net" stroke={C.ink} strokeWidth={2} dot={{ r: 3, fill: C.ink }} />
              </ComposedChart>
            </ResponsiveContainer>
          )}
          <p className="chart-foot">Green bars are money in, red bars are money out; the line is what you kept.</p>
        </ChartCard>

        <ChartCard title="Where the money went" sub="This month by category">
          <div className="alloc-chart">
            <Donut
              data={categorySlices}
              height={200}
              centerValue={fmtMoneyShort(monthCatsTotal)}
              centerLabel="spent this month"
              emptyText="No spending recorded this month."
            />
            <Legend items={categorySlices} total={monthCatsTotal} />
          </div>
        </ChartCard>
      </div>

      {trend.length > 1 && (
        <ChartCard title="Net position trend" sub="Cumulative income minus spending over the last 6 months">
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart data={trend} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
              <defs>
                <linearGradient id="dashTrendFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.accent} stopOpacity={0.26} />
                  <stop offset="100%" stopColor={C.accent} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
              <XAxis dataKey="date" tickFormatter={(v: string) => fmtDate(v)} minTickGap={56} {...axisProps} />
              <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={72} {...axisProps} />
              <Tooltip content={<MoneyTooltip />} />
              <ReferenceLine y={0} stroke="var(--border)" />
              <Area isAnimationActive={false} type="monotone" dataKey="net" name="Cumulative net" stroke={C.accent} strokeWidth={2} fill="url(#dashTrendFill)" />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>
      )}

      <div className="card">
        <div className="row row-wrap">
          <h3 style={{ margin: 0 }}>This month</h3>
          <span className="muted" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span>Earned <strong style={{ color: "var(--green)" }}>{fmtMoney(monthIncome)}</strong> · Spent <strong style={{ color: "var(--red)" }}>{fmtMoney(monthSpent)}</strong></span>
            <Link className="btn small" to="/budgets">Detailed budgets →</Link>
          </span>
        </div>
        {budgetErr && <div className="alert error" style={{ marginTop: 10 }}>Couldn’t save budget to the database: {budgetErr}</div>}
        {budget > 0 ? (
          <>
            <div className="progress" style={{ marginTop: 14 }}>
              <div style={{ width: `${budgetPct}%`, background: monthSpent > budget ? "var(--red)" : "var(--accent)" }} />
            </div>
            <div className="row row-wrap" style={{ marginTop: 8 }}>
              <span className="muted">{fmtMoney(monthSpent)} of {fmtMoney(budget)} budget · {budgetPct}% used</span>
              <span className="muted" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>{monthSpent > budget
                ? <strong style={{ color: "var(--red)" }}>Over by {fmtMoney(monthSpent - budget)}</strong>
                : <><strong style={{ color: "var(--green)" }}>{fmtMoney(budget - monthSpent)}</strong> left</>}
                <button className="btn small ghost" onClick={() => { setBudgetInput(String(budget)); }}>Change</button>
                <button className="btn small ghost danger" onClick={clearBudget} disabled={budgetSaving}>Clear</button></span>
            </div>
            {budgetInput !== "" && (
              <div className="toolbar" style={{ margin: "10px 0 0" }}>
                <input type="number" min="0" step="1" inputMode="numeric" placeholder="Monthly budget (₹)" value={budgetInput} onChange={(e) => setBudgetInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveBudget(); }} />
                <button className="btn primary" onClick={saveBudget} disabled={budgetSaving}>{budgetSaving ? "Saving…" : "Set budget"}</button>
              </div>
            )}
          </>
        ) : (
          <div className="toolbar" style={{ margin: "12px 0 0" }}>
            <input type="number" min="0" step="1" inputMode="numeric" placeholder="Set a monthly spending budget (₹), e.g. 30000" value={budgetInput} onChange={(e) => setBudgetInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveBudget(); }} />
            <button className="btn primary" onClick={saveBudget} disabled={budgetSaving}>{budgetSaving ? "Saving…" : "Set budget"}</button>
          </div>
        )}
      </div>

      <div className="grid cols-2">
        <div className="card">
          <div className="row row-wrap"><h3>Loans — owed to you</h3>
            <span style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {activeLoans.length > 0 && <strong className="money-val" style={{ color: "var(--green)" }}>{fmtMoney(pendingTotal)} pending</strong>}
              <Link className="btn small" to="/loans">Manage loans →</Link>
            </span></div>
          <p className="muted" style={{ margin: "2px 0 0" }}>Tracked in a separate ledger — loans never change account balances.</p>
          {activeLoans.length === 0 && <p className="muted" style={{ marginBottom: 0 }}>No pending loans — nobody owes you anything right now.</p>}
          {activeLoans.slice(0, 5).map((l) => (
            <div key={l.id} className="row" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
              <div style={{ minWidth: 0 }}><strong>{l.person}</strong>{" "}
                {l.overdue ? <span className="pill expense">Overdue</span> : <span className="pill warn">Pending</span>}<br />
                <span className="muted">lent {fmtMoney(l.principal)} on {fmtDate(l.start_date)}{l.due_date ? ` · expected back ${fmtDate(l.due_date)}` : ""} · repaid {fmtMoney(l.repaid)}</span></div>
              <strong className="money-val" style={{ color: "var(--amber)" }}>{fmtMoney(l.pending)}</strong>
            </div>
          ))}
          {activeLoans.length > 5 && <p className="muted" style={{ margin: "8px 0 0" }}>+{activeLoans.length - 5} more pending — see the Loans page.</p>}
        </div>
        <div className="card">
          <div className="row"><h3>Subscriptions</h3><span className="muted">{subscriptions.length} active</span></div>
          {subscriptions.length === 0 && <p className="muted">No active subscriptions. Add one from Accounts → New recurring payment.</p>}
          {subscriptions.map((r) => (
            <div key={r.id} className="row" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
              <div style={{ minWidth: 0 }}><strong>{r.title}</strong> <span className="pill grey">Subscription</span><br />
                <span className="muted">Next {fmtDate(r.next_due)} · {r.account_name}</span></div>
              <strong className="money-val">{fmtMoney(r.amount)}<span className="muted">/{r.recurrence === "monthly" ? "mo" : r.recurrence.replace("_", " ")}</span></strong>
            </div>
          ))}
        </div>
      </div>

      <div className="grid cols-2">
        <div className="card">
          <div className="row"><h3>Accounts</h3><Link className="btn small" to="/accounts">Manage</Link></div>
          {data.accounts.length === 0 && (
            <div className="empty" style={{ marginTop: 8 }}>
              <p style={{ margin: "0 0 10px" }}>No accounts yet — create one to start tracking money.</p>
              <Link className="btn primary" to="/accounts">Create account</Link>
            </div>
          )}
          {data.accounts.map((a) => (
            <div key={a.id} className="row" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
              <div style={{ minWidth: 0 }}><strong>{a.name}</strong> <span className="muted">· {a.type}</span></div>
              <strong className="money-val">{fmtMoney(a.current_balance)}</strong>
            </div>
          ))}
        </div>
        <div className="card">
          <h3>Upcoming recurring payments</h3>
          {rec.length === 0 && <p className="muted">None scheduled.</p>}
          {rec.slice(0, 6).map((r) => (
            <div key={r.id} className="row" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
              <div style={{ minWidth: 0 }}><strong>{r.title}</strong> <span className="muted">· {r.account_name} · {r.recurrence.replace("_", " ")}</span><br />
                <span className="muted">Due {fmtDate(r.next_due)}{r.category ? ` · ${r.category}` : ""}</span></div>
              <strong className="money-val">{fmtMoney(r.amount)}</strong>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="row"><h3>Payment deadlines</h3><span className="muted">{data.overdue_deadlines} overdue</span></div>
        {deadlines.length === 0 && <p className="muted">No pending deadlines.</p>}
        {deadlines.map((d) => (
          <div key={d.id} className="row" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
            <div><strong>{d.title}</strong> <span className="muted">· due {fmtDate(d.due_date)}{d.amount ? ` · ${fmtMoney(d.amount)}` : ""}</span><br />
              <span className="muted">{d.description}</span></div>
            <span className={`pill ${d.due_date < today ? "expense" : "warn"}`}>{d.due_date < today ? "Overdue" : "Upcoming"}</span>
          </div>
        ))}
      </div>

      <TransactionModal open={modal} onClose={() => setModal(false)} onSaved={load} defaultKind={modalKind} />
    </div>
  );
}
