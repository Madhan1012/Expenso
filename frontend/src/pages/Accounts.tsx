import { useCallback, useEffect, useState } from "react";
import { api, fmtDate, fmtMoney, fmtMoneyShort, todayISO, EXPENSE_CATEGORIES, INCOME_CATEGORIES, type Account, type Recurring, type Deadline } from "../api/client";
import { Loading } from "../components/Layout";
import { Donut } from "../components/charts";
import { CHART_COLORS } from "../theme";
import { useOnReconnected } from "../services/offlineCache";

const RECS = ["daily_1","daily_2","daily_3","daily_4","daily_5","daily_6","weekly","monthly","yearly"];

export default function Accounts() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [rec, setRec] = useState<Recurring[]>([]);
  const [deadlines, setDeadlines] = useState<Deadline[]>([]);
  const [loading, setLoading] = useState(true);
  const [acc, setAcc] = useState({ name: "", type: "checking", opening_balance: "" });
  const [rp, setRp] = useState({ account_id: "", title: "", amount: "", kind: "expense", category: "General", start_date: todayISO(), recurrence: "weekly" });
  const [dl, setDl] = useState({ title: "", description: "", amount: "", due_date: todayISO() });
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const [a, r, d] = await Promise.all([api.accounts(), api.recurring(), api.deadlines()]);
      setAccounts(a); setRec(r); setDeadlines(d);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load accounts");
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useOnReconnected(load);

  async function createAccount() {
    setErr(""); setMsg("");
    try {
      if (!acc.name.trim()) throw new Error("Enter an account name.");
      await api.createAccount({ name: acc.name.trim(), type: acc.type.trim() || "checking", opening_balance: Number(acc.opening_balance) || 0 });
      setAcc({ name: "", type: "checking", opening_balance: "" });
      setMsg("Account created.");
      load();
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }

  async function createRec() {
    setErr("");
    try {
      await api.createRecurring({
        account_id: Number(rp.account_id), title: rp.title.trim(), amount: Number(rp.amount),
        kind: rp.kind, category: rp.category.trim() || "General", start_date: rp.start_date, recurrence: rp.recurrence,
      });
      setRp({ account_id: "", title: "", amount: "", kind: "expense", category: "General", start_date: todayISO(), recurrence: "weekly" });
      setMsg("Recurring payment saved.");
      load();
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }

  async function createDl() {
    setErr("");
    try {
      await api.createDeadline({ title: dl.title.trim(), description: dl.description.trim(), amount: Number(dl.amount) || 0, due_date: dl.due_date });
      setDl({ title: "", description: "", amount: "", due_date: todayISO() });
      setMsg("Deadline saved.");
      load();
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
  }

  if (loading) return <Loading />;
  const totalBalance = accounts.reduce((sum, a) => sum + a.current_balance, 0);
  const balanceSlices = accounts
    .filter((a) => a.current_balance > 0)
    .sort((a, b) => b.current_balance - a.current_balance)
    .map((a, i) => ({ name: a.name, value: a.current_balance, color: CHART_COLORS[i % CHART_COLORS.length] }));
  return (
    <div className="grid">
      <div>
        <h1 className="page-title">Accounts</h1>
        <p className="page-sub">Accounts, recurring payments and deadlines — amounts in ₹.</p>
      </div>
      {err && <div className="alert error">{err}</div>}
      {msg && !err && <div className="alert success">{msg}</div>}

      <div className="grid cols-2-wide">
        <div className="card">
          <h3>Create account</h3>
          <label>Name</label><input value={acc.name} onChange={(e) => setAcc({ ...acc, name: e.target.value })} placeholder="e.g. Main Checking" />
          <div style={{ height: 8 }} />
          <label>Type</label>
          <select value={acc.type} onChange={(e) => setAcc({ ...acc, type: e.target.value })}>
            <option value="checking">Checking</option>
            <option value="savings">Savings</option>
            <option value="cash">Cash</option>
            <option value="credit card">Credit card</option>
            <option value="wallet">Wallet</option>
            <option value="investment">Investment</option>
          </select>
          <div style={{ height: 8 }} />
          <label>Opening balance (₹)</label><input type="number" min="0" step="0.01" inputMode="decimal" value={acc.opening_balance} onChange={(e) => setAcc({ ...acc, opening_balance: e.target.value })} placeholder="0" />
          <div style={{ height: 12 }} />
          <button className="btn primary" onClick={createAccount}>Create</button>
        </div>
        <div className="card">
          <div className="row">
            <h3>All accounts ({accounts.length})</h3>
            <span className="muted">Total {fmtMoney(totalBalance)}</span>
          </div>
          {accounts.length === 0 ? <p className="muted">No accounts yet.</p> : (
            <div className="alloc-chart" style={{ marginTop: 10 }}>
              <Donut
                data={balanceSlices}
                height={180}
                centerValue={fmtMoneyShort(totalBalance)}
                centerLabel="total balance"
                emptyText="Balances will appear once accounts hold money."
              />
              <div>
                {accounts.map((a) => (
                  <div key={a.id} className="row row-wrap" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
                    <div style={{ minWidth: 0 }}><strong>{a.name}</strong> <span className="muted">· {a.type}</span></div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }}>
                      <strong className="money-val">{fmtMoney(a.current_balance)}</strong>
                      <button className="btn small danger" onClick={() => { if (confirm(`Delete account “${a.name}”? This cannot be undone.`)) api.deleteAccount(a.id).then(load).catch((e) => setErr(e.message)); }}>Delete</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="grid cols-2-wide">
        <div className="card">
          <h3>New recurring payment</h3>
          <div className="form-grid">
            <div><label>Account</label><select value={rp.account_id} onChange={(e) => setRp({ ...rp, account_id: e.target.value })}>
              <option value="">Select…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select></div>
            <div><label>Kind</label><select value={rp.kind} onChange={(e) => setRp({ ...rp, kind: e.target.value })}>
              <option value="expense">Expense</option><option value="income">Income</option>
            </select></div>
            <div><label>Title</label><input value={rp.title} onChange={(e) => setRp({ ...rp, title: e.target.value })} /></div>
            <div><label>Amount (₹)</label><input type="number" min="0" step="0.01" inputMode="decimal" value={rp.amount} onChange={(e) => setRp({ ...rp, amount: e.target.value })} /></div>
            <div><label>Category</label><input list="rp-categories" value={rp.category} onChange={(e) => setRp({ ...rp, category: e.target.value })} placeholder="General" />
              <datalist id="rp-categories">{(rp.kind === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES).map((c) => <option key={c} value={c} />)}</datalist></div>
            <div><label>Start date</label><input type="date" value={rp.start_date} onChange={(e) => setRp({ ...rp, start_date: e.target.value })} /></div>
            <div><label>Recurrence</label><select value={rp.recurrence} onChange={(e) => setRp({ ...rp, recurrence: e.target.value })}>
              {RECS.map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}
            </select></div>
          </div>
          <div style={{ height: 12 }} /><button className="btn primary" onClick={createRec}>Save recurring</button>
          <div style={{ height: 12 }} />
          {rec.map((r) => (
            <div key={r.id} className="row row-wrap" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
              <span style={{ minWidth: 0 }}><strong>{r.title}</strong> <span className="muted">{r.recurrence.replace("_", " ")} · next {fmtDate(r.next_due)} · {r.active ? "active" : "paused"}{r.category ? ` · ${r.category}` : ""}</span></span>
              <span style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button className="btn small" onClick={() => api.toggleRecurring(r.id, !r.active).then(load)}>{r.active ? "Pause" : "Resume"}</button>
                <button className="btn small danger" onClick={() => { if (confirm(`Delete recurring payment “${r.title}”?`)) api.deleteRecurring(r.id).then(load); }}>Delete</button>
              </span>
            </div>
          ))}
        </div>
        <div className="card">
          <h3>New payment deadline</h3>
          <label>Title</label><input value={dl.title} onChange={(e) => setDl({ ...dl, title: e.target.value })} />
          <div style={{ height: 8 }} />
          <label>Description</label><input value={dl.description} onChange={(e) => setDl({ ...dl, description: e.target.value })} />
          <div style={{ height: 8 }} />
          <div className="form-grid">
            <div><label>Amount</label><input type="number" min="0" step="0.01" value={dl.amount} onChange={(e) => setDl({ ...dl, amount: e.target.value })} /></div>
            <div><label>Due date</label><input type="date" value={dl.due_date} onChange={(e) => setDl({ ...dl, due_date: e.target.value })} /></div>
          </div>
          <div style={{ height: 12 }} /><button className="btn primary" onClick={createDl}>Save deadline</button>
          <div style={{ height: 12 }} />
          {deadlines.map((d) => (
            <div key={d.id} className="row row-wrap" style={{ padding: "8px 0", borderTop: "1px solid var(--border-soft)" }}>
              <span style={{ minWidth: 0 }}><strong>{d.title}</strong> <span className="muted">due {fmtDate(d.due_date)} · {fmtMoney(d.amount)}{d.done ? " · done" : ""}</span></span>
              <span style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button className="btn small" onClick={() => api.toggleDeadline(d.id, !d.done).then(load)}>{d.done ? "Reopen" : "Done"}</button>
                <button className="btn small danger" onClick={() => { if (confirm(`Delete deadline “${d.title}”?`)) api.deleteDeadline(d.id).then(load); }}>Delete</button>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
