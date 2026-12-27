import { useCallback, useEffect, useMemo, useState } from "react";
import { ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
import { api, categoryOf, downloadCSV, fmtDate, fmtMoney, fmtMoneyShort, toISODate, todayISO, type Account, type Tx } from "../api/client";
import { Loading } from "../components/Layout";
import { ChartCard, MoneyTooltip } from "../components/charts";
import { axisProps } from "../components/chartUtils";
import { C } from "../theme";
import { useOnReconnected } from "../services/offlineCache";

const PAGE = 100;

export default function Statements() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [startBalance, setStartBalance] = useState(0);
  const [account, setAccount] = useState("all");
  const [start, setStart] = useState("2020-01-01");
  const [end, setEnd] = useState(todayISO());
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(PAGE);

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const accs = await api.accounts();
      setAccounts(accs);
      const opening = account === "all"
        ? accs.filter((a) => a.name !== "Bank Minimum Balance" && !["unuseable", "unusable"].includes(a.type.trim().toLowerCase()))
            .reduce((s, a) => s + a.opening_balance, 0)
        : (accs.find((a) => a.id === Number(account))?.opening_balance ?? 0);
      // Balance carried into the period = opening + net of everything before `start`.
      const [y, m, d] = start.split("-").map(Number);
      const priorEnd = toISODate(new Date(y, m - 1, d - 1));
      const acctQ = account === "all" ? "" : `account_id=${account}&`;
      const [rows, prior] = await Promise.all([
        api.statements(account, start, end),
        api.transactions(`?${acctQ}end=${priorEnd}&limit=2000`),
      ]);
      const priorNet = prior.reduce((s, t) => s + (t.kind === "income" ? t.amount : -t.amount), 0);
      setStartBalance(opening + priorNet);
      setTxs(rows);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load statement");
    } finally { setLoading(false); }
  }, [account, start, end]);

  useEffect(() => { load(); }, [account]); // eslint-disable-line react-hooks/exhaustive-deps
  useOnReconnected(load);
  useEffect(() => { setVisible(PAGE); }, [search, account]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return txs;
    return txs.filter((t) =>
      t.name.toLowerCase().includes(q) ||
      categoryOf(t).toLowerCase().includes(q) ||
      (t.account_name ?? "").toLowerCase().includes(q),
    );
  }, [txs, search]);

  const totals = useMemo(() => ({
    income: txs.filter((t) => t.kind === "income").reduce((s, t) => s + t.amount, 0),
    expense: txs.filter((t) => t.kind === "expense").reduce((s, t) => s + t.amount, 0),
  }), [txs]);

  // Running balance after each transaction, computed chronologically from the opening balance of the period.
  const running = useMemo(() => {
    const map = new Map<number, number>();
    let bal = startBalance;
    [...txs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id)).forEach((t) => {
      bal += t.kind === "income" ? t.amount : -t.amount;
      map.set(t.id, bal);
    });
    return map;
  }, [txs, startBalance]);

  const balanceSeries = useMemo(
    () => [...txs]
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
      .map((t) => ({ date: t.date, balance: running.get(t.id) ?? startBalance })),
    [txs, running, startBalance],
  );

  function exportCSV() {
    downloadCSV(`expenso-statement-${start}-to-${end}.csv`, [
      ["Date", "Name", "Category", "Type", "Account", "Amount (INR)", "Running balance (INR)"],
      ...filtered.map((t) => [
        t.date, t.name, categoryOf(t), t.kind, t.account_name ?? "",
        t.kind === "income" ? t.amount : -t.amount,
        running.get(t.id)?.toFixed(2) ?? "",
      ]),
    ]);
  }

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">Statements</h1>
          <p className="page-sub">Opening balance {fmtMoney(startBalance)} · income {fmtMoney(totals.income)} · spent {fmtMoney(totals.expense)} · net {fmtMoney(totals.income - totals.expense)}</p>
        </div>
        <button className="btn" onClick={exportCSV} disabled={filtered.length === 0}>Export CSV</button>
      </div>
      {err && <div className="alert error">Couldn’t load statement: {err} <button className="btn small" style={{ marginLeft: 8 }} onClick={load}>Retry</button></div>}

      {!loading && balanceSeries.length > 1 && (
        <ChartCard title="Balance through the period" sub={`Opening ${fmtMoney(startBalance)} · ${balanceSeries.length} transactions`}>
          <ResponsiveContainer width="100%" height={230}>
            <AreaChart data={balanceSeries} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
              <defs>
                <linearGradient id="statementBalFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={C.accent} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={C.accent} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
              <XAxis dataKey="date" tickFormatter={(v: string) => fmtDate(v)} minTickGap={48} {...axisProps} />
              <YAxis tickFormatter={(v: number) => fmtMoneyShort(v)} width={80} domain={["auto", "auto"]} {...axisProps} />
              <Tooltip content={<MoneyTooltip />} />
              <Area isAnimationActive={false} type="monotone" dataKey="balance" name="Running balance" stroke={C.accent} strokeWidth={2} fill="url(#statementBalFill)" />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>
      )}

      <div className="card">
        <div className="filter-grid" style={{ marginBottom: 14 }}>
          <select className="filter-full" value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Account">
            <option value="all">All accounts</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} aria-label="Start date" />
          <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} aria-label="End date" />
          <input className="filter-search" type="search" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search statement" />
          <button className="btn primary" onClick={load}>Apply</button>
        </div>
        {loading ? <Loading /> : (
          <>
            <div className="desktop-table">
              <table>
                <thead><tr><th>Date</th><th>Name</th><th>Category</th><th>Type</th><th>Account</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead>
                <tbody>
                  {filtered.slice(0, visible).map((t) => (
                    <tr key={t.id}>
                      <td>{fmtDate(t.date)}</td>
                      <td><strong>{t.name}</strong></td>
                      <td><span className="pill grey">{categoryOf(t)}</span></td>
                      <td><span className={`pill ${t.kind}`}>{t.kind}</span></td>
                      <td>{t.account_name}</td>
                      <td className="num" style={{ color: t.kind === "income" ? "var(--green)" : "var(--red)", fontWeight: 600 }}>
                        {t.kind === "income" ? "+" : "−"}{fmtMoney(t.amount)}
                      </td>
                      <td className="num muted">{fmtMoney(running.get(t.id) ?? 0)}</td>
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
                    <strong className="money-val" style={{ color: t.kind === "income" ? "var(--green)" : "var(--red)", fontSize: 15 }}>
                      {t.kind === "income" ? "+" : "−"}{fmtMoney(t.amount)}
                    </strong>
                  </div>
                  <div className="mobile-tx-meta">
                    <span className={`pill ${t.kind}`}>{t.kind}</span>
                    <span className="pill grey">{categoryOf(t)}</span>
                    <span>{fmtDate(t.date)}</span>
                    {t.account_name && <span>· {t.account_name}</span>}
                  </div>
                  <div className="mobile-tx-foot">
                    <span className="muted">Running balance</span>
                    <strong className="money-val">{fmtMoney(running.get(t.id) ?? 0)}</strong>
                  </div>
                </article>
              ))}
            </div>
            {filtered.length === 0 && <p className="center">No transactions in this range.</p>}
          </>
        )}
        {!loading && filtered.length > visible && (
          <div className="center" style={{ paddingBottom: 0 }}>
            <button className="btn" onClick={() => setVisible((v) => v + PAGE)}>Show more ({Math.min(visible, filtered.length)} of {filtered.length})</button>
          </div>
        )}
      </div>
    </div>
  );
}
