import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid,
} from "recharts";
import { api, categoryOf, downloadCSV, fmtDate, fmtMoney, fmtMoneyShort, recentMonths, type Account, type Tx } from "../api/client";
import { Loading } from "../components/Layout";
import TransactionModal from "../components/TransactionModal";
import { ChartCard, Donut, Legend, MoneyTooltip } from "../components/charts";
import { axisProps, topWithOther } from "../components/chartUtils";
import { C, colorFor, CHART_CURSOR } from "../theme";
import { useOnReconnected } from "../services/offlineCache";

const PAGE = 50;

export default function ExpenseLog() {
  const [txs, setTxs] = useState<Tx[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [search, setSearch] = useState("");
  const [account, setAccount] = useState("all");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState("date-desc");
  const [visible, setVisible] = useState(PAGE);
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState<Tx | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const [t, a] = await Promise.all([api.transactions("?kind=expense&limit=2000"), api.accounts()]);
      setTxs(t); setAccounts(a);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load expenses");
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useOnReconnected(load);
  useEffect(() => { setVisible(PAGE); }, [search, account, category, sort]);

  const categories = useMemo(
    () => [...new Set(txs.map(categoryOf))].sort(),
    [txs],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const out = txs.filter((t) =>
      (account === "all" || t.account_id === Number(account)) &&
      (category === "all" || categoryOf(t) === category) &&
      (!q || t.name.toLowerCase().includes(q) || categoryOf(t).toLowerCase().includes(q) || (t.account_name ?? "").toLowerCase().includes(q)),
    );
    const [field, dir] = sort.split("-");
    out.sort((a, b) => {
      const av = field === "amount" ? a.amount : a.date;
      const bv = field === "amount" ? b.amount : b.date;
      return dir === "asc" ? (av > bv ? 1 : -1) : (av < bv ? 1 : -1);
    });
    return out;
  }, [txs, account, category, search, sort]);

  const total = filtered.reduce((s, t) => s + t.amount, 0);

  const monthly = recentMonths(6).map((m) => ({ ...m, total: 0 }));
  const categoryTotals = new Map<string, number>();
  filtered.forEach((t) => {
    const bucket = monthly.find((m) => m.key === t.date.slice(0, 7));
    if (bucket) bucket.total += t.amount;
    const cat = categoryOf(t);
    categoryTotals.set(cat, (categoryTotals.get(cat) ?? 0) + t.amount);
  });
  const categorySlices = topWithOther(
    [...categoryTotals.entries()].map(([name, value]) => ({ name, value })),
    7, (c) => c.name, (c) => c.value,
  ).map((s) => ({ ...s, color: s.name === "Other categories" ? C.neutral : colorFor(s.name) }));
  const hasTrend = monthly.some((m) => m.total > 0);

  async function remove(t: Tx) {
    if (!confirm(`Delete “${t.name}” (${fmtMoney(t.amount)})? The account balance will be restored.`)) return;
    try {
      await api.deleteTransaction(t.id);
      setTxs((xs) => xs.filter((x) => x.id !== t.id));
    } catch (e) { setErr(e instanceof Error ? e.message : "Delete failed"); }
  }

  function exportCSV() {
    downloadCSV("expenso-expenses.csv", [
      ["Date", "Name", "Category", "Account", "Amount (INR)"],
      ...filtered.map((t) => [t.date, t.name, categoryOf(t), t.account_name ?? "", t.amount]),
    ]);
  }

  if (loading) return <Loading />;
  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">Expenses</h1>
          <p className="page-sub">{filtered.length} entr{filtered.length === 1 ? "y" : "ies"} · {fmtMoney(total)} total</p>
        </div>
        <div className="page-head-actions page-actions-mobile">
          <button className="btn" onClick={exportCSV} disabled={filtered.length === 0}>Export CSV</button>
          <button className="btn primary" onClick={() => { setEditing(null); setModal(true); }}>+ Add expense</button>
        </div>
      </div>
      {err && <div className="alert error">Couldn’t load expenses: {err} <button className="btn small" style={{ marginLeft: 8 }} onClick={load}>Retry</button></div>}

      {filtered.length > 0 && (
        <div className="grid cols-2" style={{ alignItems: "stretch" }}>
          <ChartCard title="Spending trend" sub="Filtered expenses by month">
            {!hasTrend ? <div className="empty chart-empty">No expenses in the last 6 months for this filter.</div> : (
              <ResponsiveContainer width="100%" height={210}>
                <BarChart data={monthly} margin={{ top: 12, right: 12, bottom: 0, left: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
                  <XAxis dataKey="label" {...axisProps} />
                  <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={72} {...axisProps} />
                  <Tooltip content={<MoneyTooltip />} cursor={{ fill: CHART_CURSOR }} />
                  <Bar isAnimationActive={false} dataKey="total" name="Spent" fill={C.expense} radius={[5, 5, 0, 0]} maxBarSize={34} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </ChartCard>
          <ChartCard title="By category" sub="Share of the filtered total">
            <div className="alloc-chart">
              <Donut data={categorySlices} height={200} centerValue={fmtMoneyShort(total)} centerLabel="filtered spend" />
              <Legend items={categorySlices} total={total} />
            </div>
          </ChartCard>
        </div>
      )}

      <div className="card">
        <div className="filter-grid" style={{ marginBottom: 14 }}>
          <input className="filter-search" type="search" placeholder="Search name, category or account…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search expenses" />
          <select value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Account">
            <option value="all">All accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
            <option value="all">All categories</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select className="filter-full" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
            <option value="date-desc">Newest first</option>
            <option value="date-asc">Oldest first</option>
            <option value="amount-desc">Highest amount</option>
            <option value="amount-asc">Lowest amount</option>
          </select>
        </div>
        <div className="desktop-table">
          <table>
            <thead><tr><th>Name</th><th>Date</th><th>Category</th><th>Account</th><th className="num">Amount</th><th></th></tr></thead>
            <tbody>
              {filtered.slice(0, visible).map((t) => (
                <tr key={t.id}>
                  <td><strong>{t.name}</strong></td>
                  <td>{fmtDate(t.date)}</td>
                  <td><span className="pill grey">{categoryOf(t)}</span></td>
                  <td>{t.account_name}</td>
                  <td className="num" style={{ color: "var(--red)", fontWeight: 600 }}>−{fmtMoney(t.amount)}</td>
                  <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                    <button className="btn small" onClick={() => { setEditing(t); setModal(true); }}>Edit</button>{" "}
                    <button className="btn small danger" onClick={() => remove(t)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mobile-cards">
          {filtered.slice(0, visible).map((t) => (
            <article key={t.id} className="mobile-tx-card">
              <div className="mobile-tx-top">
                <span className="mobile-tx-title">{t.name}</span>
                <strong className="money-val" style={{ color: "var(--red)", fontSize: 15 }}>−{fmtMoney(t.amount)}</strong>
              </div>
              <div className="mobile-tx-meta">
                <span className="pill grey">{categoryOf(t)}</span>
                <span>{fmtDate(t.date)}</span>
                {t.account_name && <span>· {t.account_name}</span>}
              </div>
              <div className="mobile-tx-foot">
                <div className="mobile-tx-actions">
                  <button className="btn small" onClick={() => { setEditing(t); setModal(true); }}>Edit</button>
                  <button className="btn small danger" onClick={() => remove(t)}>Delete</button>
                </div>
              </div>
            </article>
          ))}
        </div>
        {filtered.length === 0 && (
          <div className="empty">
            <p style={{ margin: "0 0 10px" }}>No expenses found{txs.length ? " for this filter" : " yet"}.</p>
            <button className="btn primary" onClick={() => { setEditing(null); setModal(true); }}>+ Add expense</button>
          </div>
        )}
        {filtered.length > visible && (
          <div className="center" style={{ paddingBottom: 0 }}>
            <button className="btn" onClick={() => setVisible((v) => v + PAGE)}>Show more ({Math.min(visible, filtered.length)} of {filtered.length})</button>
          </div>
        )}
      </div>
      <TransactionModal open={modal} editing={editing} onClose={() => { setModal(false); setEditing(null); }} onSaved={load} defaultKind="expense" />
    </div>
  );
}
