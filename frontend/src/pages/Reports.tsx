import { useCallback, useEffect, useMemo, useState } from "react";
import { api, fmtMoney, fmtMoneyShort, fmtDate, toISODate, type Account, type Report } from "../api/client";
import { Loading } from "../components/Layout";
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar, Cell,
  XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine,
} from "recharts";
import { Donut, Legend, MoneyTooltip } from "../components/charts";
import { axisProps } from "../components/chartUtils";
import { C, colorFor, CHART_CURSOR } from "../theme";
import { useOnReconnected } from "../services/offlineCache";

export default function Reports() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [account, setAccount] = useState("all");
  const [preset, setPreset] = useState("month-start");
  const [range, setRange] = useState({ start: "", end: toISODate(new Date()) });
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    const now = new Date();
    setRange({ start: toISODate(new Date(now.getFullYear(), now.getMonth(), 1)), end: toISODate(now) });
    api.accounts().then(setAccounts).catch(() => {});
  }, []);

  useEffect(() => {
    const now = new Date();
    if (preset === "last-week") setRange({ start: toISODate(new Date(now.getTime() - 7 * 864e5)), end: toISODate(now) });
    else if (preset === "last-month") setRange({ start: toISODate(new Date(now.getTime() - 30 * 864e5)), end: toISODate(now) });
    else if (preset === "last-3-months") setRange({ start: toISODate(new Date(now.getTime() - 90 * 864e5)), end: toISODate(now) });
    else if (preset === "month-start") setRange({ start: toISODate(new Date(now.getFullYear(), now.getMonth(), 1)), end: toISODate(now) });
    else if (preset === "this-year") setRange({ start: toISODate(new Date(now.getFullYear(), 0, 1)), end: toISODate(now) });
  }, [preset]);

  const loadReport = useCallback(() => {
    if (!range.start || !range.end) return;
    setLoading(true);
    setErr("");
    api.report(account, range.start, range.end)
      .then(setReport)
      .catch((e) => setErr(e instanceof Error ? e.message : "Failed to load report"))
      .finally(() => setLoading(false));
  }, [account, range.start, range.end]);

  useEffect(() => { loadReport(); }, [loadReport]);

  const reloadAll = useCallback(() => {
    api.accounts().then(setAccounts).catch(() => {});
    loadReport();
  }, [loadReport]);
  useOnReconnected(reloadAll);

  const dailyNet = useMemo(() => {
    if (!report || !range.start || !range.end) return [];
    const byDate = new Map(report.daily.map((d) => [d.date, d]));
    const out: { date: string; income: number; expense: number; net: number; daily_net: number }[] = [];
    let cursor = range.start;
    let cumulative = 0;
    for (let i = 0; i < 4000 && cursor <= range.end; i++) {
      const row = byDate.get(cursor);
      const income = row?.income ?? 0;
      const expense = row?.expense ?? 0;
      cumulative += income - expense;
      out.push({ date: cursor, income, expense, net: cumulative, daily_net: income - expense });
      const [y, m, d] = cursor.split("-").map(Number);
      cursor = toISODate(new Date(y, m - 1, d + 1));
    }
    return out;
  }, [report, range.start, range.end]);
  const categories = useMemo(
    () => (report?.by_category ?? []).filter((c) => c.expense > 0),
    [report],
  );
  const catTotal = categories.reduce((s, c) => s + c.expense, 0);
  const categorySlices = categories.map((c) => ({
    name: c.category,
    value: c.expense,
    color: colorFor(c.category),
    note: `${c.count} txn${Number(c.count) === 1 ? "" : "s"}`,
  }));
  const savingsRate = report && report.total_income > 0 ? (report.net / report.total_income) * 100 : null;

  return (
    <div className="grid">
      <div>
        <h1 className="page-title">Reports</h1>
        <p className="page-sub">Income, spending and balance trends — all amounts in ₹.</p>
      </div>
      <div className="card">
        <div className="filter-grid">
          <select value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Account">
            <option value="all">All accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select value={preset} onChange={(e) => setPreset(e.target.value)} aria-label="Range preset">
            <option value="last-week">Last 7 days</option>
            <option value="month-start">This month</option>
            <option value="last-month">Last 30 days</option>
            <option value="last-3-months">Last 3 months</option>
            <option value="this-year">This year</option>
            <option value="custom">Custom range</option>
          </select>
          <input type="date" value={range.start} disabled={preset !== "custom"} onChange={(e) => setRange({ ...range, start: e.target.value })} aria-label="Start date" />
          <input type="date" value={range.end} disabled={preset !== "custom"} onChange={(e) => setRange({ ...range, end: e.target.value })} aria-label="End date" />
        </div>
      </div>

      {err && <div className="alert error">Couldn’t load the report: {err}</div>}

      {loading || !report ? <Loading /> : (
        <>
          <div className="grid cols-3 kpi-grid">
            <div className="card hover"><h3>{account === "all" ? "Total balance" : "Account balance"}</h3><div className="big">{fmtMoney(report.total_balance)}</div>
              <div className="muted">Current, across the selected account{account === "all" ? "s" : ""}</div></div>
            <div className="card hover"><h3>Income in range</h3><div className="big" style={{ color: "var(--green)" }}>{fmtMoney(report.total_income)}</div>
              <div className="muted">{fmtDate(range.start)} → {fmtDate(range.end)}</div></div>
            <div className="card hover"><h3>Expenditure in range</h3><div className="big" style={{ color: "var(--red)" }}>{fmtMoney(report.total_expense)}</div>
              <div className="muted">Net {fmtMoney(report.net)}</div>
              {savingsRate !== null && (
                <>
                  <div className="progress" style={{ marginTop: 10 }} role="progressbar" aria-valuenow={Math.round(Math.max(0, savingsRate))}
                    aria-valuemin={0} aria-valuemax={100} aria-label="Share of income kept">
                    <div style={{ width: `${Math.max(0, Math.min(100, savingsRate))}%`, background: savingsRate >= 0 ? "var(--green)" : "var(--red)" }} />
                  </div>
                  <div className="muted" style={{ marginTop: 4 }}>{savingsRate >= 0
                    ? `Saved ${savingsRate.toFixed(0)}% of income`
                    : `Spending exceeded income by ${Math.abs(savingsRate).toFixed(0)}%`}</div>
                </>
              )}
            </div>
          </div>

          <div className="card">
            <h3>Income vs expenditure</h3>
            {report.daily.length === 0 ? <p className="muted">No transactions in this range.</p> : (
              <ResponsiveContainer width="100%" height={280}>
                <AreaChart data={dailyNet} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
                  <defs>
                    <linearGradient id="incFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.income} stopOpacity={0.28} /><stop offset="100%" stopColor={C.income} stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="expFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.expense} stopOpacity={0.26} /><stop offset="100%" stopColor={C.expense} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
                  <XAxis dataKey="date" tickFormatter={(v: string) => fmtDate(v)} minTickGap={48} {...axisProps} />
                  <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={72} {...axisProps} />
                  <Tooltip content={<MoneyTooltip />} />
                  <Area isAnimationActive={false} type="monotone" dataKey="income" name="Income" stroke={C.income} strokeWidth={2} fill="url(#incFill)" />
                  <Area isAnimationActive={false} type="monotone" dataKey="expense" name="Expenditure" stroke={C.expense} strokeWidth={2} fill="url(#expFill)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="grid cols-2">
            <div className="card">
              <h3>Daily net (income − expenditure)</h3>
              {dailyNet.every((d) => d.income === 0 && d.expense === 0) ? <p className="muted">No transactions in this range.</p> : (
                <ResponsiveContainer width="100%" height={240}>
                  <BarChart data={dailyNet} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={(v: string) => fmtDate(v)} minTickGap={48} {...axisProps} />
                    <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={72} {...axisProps} />
                    <Tooltip content={<MoneyTooltip />} cursor={{ fill: CHART_CURSOR }} />
                    <ReferenceLine y={0} stroke="var(--muted)" />
                    <Bar isAnimationActive={false} dataKey="daily_net" name="Daily net" radius={[5, 5, 0, 0]}>
                      {dailyNet.map((d, i) => <Cell key={i} fill={d.daily_net >= 0 ? C.income : C.expense} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
              <p className="muted">Green days earned more than they spent; red days spent more.</p>
            </div>

            <div className="card">
              <h3>Spending by category</h3>
              {categories.length === 0 ? <p className="muted">No expenses in this range yet — categories appear here once you tag expenses.</p> : (
                <div className="alloc-chart">
                  <Donut data={categorySlices} height={210} centerValue={fmtMoney(catTotal)} centerLabel="total spent" />
                  <Legend items={categorySlices} total={catTotal} />
                </div>
              )}
            </div>
          </div>

          <div className="grid cols-2">
            <div className="card">
              <h3>Balance trend in period</h3>
              {report.daily.length === 0 ? <p className="muted">No data.</p> : (
                <ResponsiveContainer width="100%" height={220}>
                  <AreaChart data={dailyNet} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
                    <defs>
                      <linearGradient id="balFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={C.accent} stopOpacity={0.3} /><stop offset="100%" stopColor={C.accent} stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={(v: string) => fmtDate(v)} minTickGap={48} {...axisProps} />
                    <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={72} domain={["auto", "auto"]} {...axisProps} />
                    <Tooltip content={<MoneyTooltip />} />
                    <Area isAnimationActive={false} type="monotone" dataKey="net" name="Cumulative net" stroke={C.accent} strokeWidth={2} fill="url(#balFill)" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
              <p className="muted">Cumulative income minus expenditure within the selected range.</p>
            </div>

            <div className="card">
              <h3>Account breakdown</h3>
              {report.by_account.filter((b) => b.count > 0).length === 0 && <p className="muted">No account activity in this range.</p>}
              {report.by_account.filter((b) => b.count > 0).map((b) => (
                <div key={b.id} className="row row-wrap legend-row">
                  <span>{b.name} <span className="muted">({b.count} txn{Number(b.count) === 1 ? "" : "s"})</span></span>
                  <span className="muted money-val"><span style={{ color: "var(--green)" }}>+{fmtMoney(b.income)}</span> / <span style={{ color: "var(--red)" }}>−{fmtMoney(b.expense)}</span></span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
