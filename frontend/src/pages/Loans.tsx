import { useCallback, useEffect, useState } from "react";
import {
  api, fmtDate, fmtMoney, todayISO,
  type Loan, type LoanOverview,
} from "../api/client";
import { Loading } from "../components/Layout";
import { useOnReconnected } from "../services/offlineCache";

/**
 * Standalone loans ledger.
 *
 * Loans never touch accounts: creating a loan or recording a repayment does
 * not change any balance, income, expense, report or budget figure. This page
 * is purely a record of money lent out and money repaid.
 */

interface LoanFormState {
  person: string;
  principal: string;
  start_date: string;
  due_date: string;
  note: string;
}

const blankForm = (): LoanFormState => ({
  person: "",
  principal: "",
  start_date: todayISO(),
  due_date: "",
  note: "",
});

type Filter = "all" | "active" | "settled" | "overdue";

export default function Loans() {
  const [data, setData] = useState<LoanOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const [showNew, setShowNew] = useState(false);
  const [newForm, setNewForm] = useState<LoanFormState>(blankForm());
  const [newErr, setNewErr] = useState("");
  const [newSaving, setNewSaving] = useState(false);

  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(todayISO());
  const [payNote, setPayNote] = useState("");
  const [payErr, setPayErr] = useState("");
  const [paySaving, setPaySaving] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<LoanFormState>(blankForm());
  const [editErr, setEditErr] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.loans();
      setData(res);
      setErr("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load loans");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useOnReconnected(load);

  function validateLoan(f: LoanFormState, repaid: number): string | null {
    if (!f.person.trim()) return "Enter who you lent the money to.";
    const principal = Math.round((Number(f.principal) || 0) * 100) / 100;
    if (!(principal > 0)) return "Enter an amount greater than ₹0.";
    if (principal < repaid - 0.005) return `Principal can’t be less than the ${fmtMoney(repaid)} already repaid.`;
    if (!f.start_date) return "Pick the date you lent the money.";
    if (f.due_date && f.due_date < f.start_date) return "The expected-return date can’t be before the loan date.";
    return null;
  }

  function payloadOf(f: LoanFormState) {
    return {
      person: f.person.trim(),
      principal: Math.round((Number(f.principal) || 0) * 100) / 100,
      start_date: f.start_date,
      due_date: f.due_date || null,
      note: f.note.trim(),
    };
  }

  async function createLoan(e: React.FormEvent) {
    e.preventDefault();
    const problem = validateLoan(newForm, 0);
    if (problem) { setNewErr(problem); return; }
    setNewSaving(true);
    setNewErr("");
    try {
      const created = await api.createLoan(payloadOf(newForm));
      setNewForm(blankForm());
      setShowNew(false);
      setNotice(`Loan of ${fmtMoney(created.principal)} to ${created.person} recorded. Account balances are unchanged.`);
      await load();
    } catch (e2) {
      setNewErr(e2 instanceof Error ? e2.message : "Failed to record loan");
    } finally {
      setNewSaving(false);
    }
  }

  function openLoan(l: Loan) {
    if (expandedId === l.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(l.id);
    setPayAmount(String(l.pending));
    setPayDate(todayISO());
    setPayNote("");
    setPayErr("");
  }

  async function recordPayment(e: React.FormEvent, l: Loan) {
    e.preventDefault();
    const amount = Math.round((Number(payAmount) || 0) * 100) / 100;
    if (!(amount > 0)) { setPayErr("Enter an amount greater than ₹0."); return; }
    if (amount > l.pending + 0.005) { setPayErr(`That’s more than the ${fmtMoney(l.pending)} still pending.`); return; }
    if (!payDate) { setPayErr("Pick the date the money came back."); return; }
    setPaySaving(true);
    setPayErr("");
    try {
      await api.addLoanPayment(l.id, { amount, date: payDate, note: payNote.trim() });
      setNotice(`${fmtMoney(amount)} repaid by ${l.person} — recorded in the loans ledger only, account balances unchanged.`);
      await load();
    } catch (e2) {
      setPayErr(e2 instanceof Error ? e2.message : "Failed to record repayment");
    } finally {
      setPaySaving(false);
    }
  }

  async function removePayment(l: Loan, paymentId: number, amount: number) {
    if (!confirm(`Remove this ${fmtMoney(amount)} repayment? ${l.person} will owe that amount again.`)) return;
    setBusyId(l.id);
    try {
      await api.deleteLoanPayment(l.id, paymentId);
      setNotice("Repayment removed — pending amount updated.");
      await load();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Failed to remove repayment");
    } finally {
      setBusyId(null);
    }
  }

  function startEdit(l: Loan) {
    setEditingId(l.id);
    setEditErr("");
    setEditForm({
      person: l.person,
      principal: String(l.principal),
      start_date: l.start_date,
      due_date: l.due_date ?? "",
      note: l.note,
    });
  }

  async function saveEdit(e: React.FormEvent, l: Loan) {
    e.preventDefault();
    const problem = validateLoan(editForm, l.repaid);
    if (problem) { setEditErr(problem); return; }
    setEditSaving(true);
    setEditErr("");
    try {
      await api.updateLoan(l.id, payloadOf(editForm));
      setEditingId(null);
      setNotice(`Loan to ${l.person} updated.`);
      await load();
    } catch (e2) {
      setEditErr(e2 instanceof Error ? e2.message : "Failed to update loan");
    } finally {
      setEditSaving(false);
    }
  }

  async function removeLoan(l: Loan) {
    const extra = l.payments.length > 0
      ? ` This also deletes its ${l.payments.length} repayment${l.payments.length === 1 ? "" : "s"}.`
      : "";
    if (!confirm(`Delete the ${fmtMoney(l.principal)} loan to ${l.person}?${extra} This cannot be undone.`)) return;
    setBusyId(l.id);
    try {
      await api.deleteLoan(l.id);
      if (expandedId === l.id) setExpandedId(null);
      if (editingId === l.id) setEditingId(null);
      setNotice(`Loan to ${l.person} deleted.`);
      await load();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Failed to delete loan");
    } finally {
      setBusyId(null);
    }
  }

  if (loading && !data) return <Loading />;
  if (err && !data) {
    return (
      <div className="empty">
        <p style={{ margin: "0 0 12px" }}>Couldn’t reach the server. Make sure the backend is running, then try again.<br /><span className="muted">{err}</span></p>
        <button className="btn primary" onClick={load}>Retry</button>
      </div>
    );
  }
  if (!data) return <Loading />;

  const { loans, summary } = data;
  const visible = loans.filter((l) =>
    filter === "all" ? true :
    filter === "active" ? !l.settled :
    filter === "settled" ? l.settled :
    l.overdue,
  );

  const filterDef: { key: Filter; label: string; count: number }[] = [
    { key: "all", label: "All loans", count: loans.length },
    { key: "active", label: "Still pending", count: summary.active },
    { key: "overdue", label: "Overdue", count: summary.overdue },
    { key: "settled", label: "Settled", count: summary.settled },
  ];

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">Loans</h1>
          <p className="page-sub">Money you’ve lent out and what has come back. Loans are tracked separately — they never change your account balances, income or expenses.</p>
        </div>
        <div className="page-head-actions">
          {summary.overdue > 0 && <span className="pill expense">{summary.overdue} overdue</span>}
          <button type="button" className="btn primary" onClick={() => { setShowNew((s) => !s); setNewErr(""); }} aria-expanded={showNew}>
            {showNew ? "Close" : "+ New loan"}
          </button>
        </div>
      </div>

      {err && <div className="alert error" role="alert">{err} <button className="btn small" style={{ marginLeft: 8 }} onClick={load}>Reload</button></div>}
      {notice && <div className="alert success" role="status">{notice} <button className="btn small ghost" onClick={() => setNotice("")} aria-label="Dismiss">✕</button></div>}

      <div className="card">
        <div className="stat-strip">
          <div>
            <div className="muted">Still owed to you</div>
            <div className="stat-value" style={{ color: "var(--amber)" }}>{fmtMoney(summary.pending_total)}</div>
            <div className="muted">{summary.active} pending loan{summary.active === 1 ? "" : "s"}</div>
          </div>
          <div>
            <div className="muted">Lent in total</div>
            <div className="stat-value">{fmtMoney(summary.principal_total)}</div>
            <div className="muted">{summary.count} loan{summary.count === 1 ? "" : "s"} recorded</div>
          </div>
          <div>
            <div className="muted">Repaid to you</div>
            <div className="stat-value" style={{ color: "var(--green)" }}>{fmtMoney(summary.repaid_total)}</div>
            <div className="muted">across all loans, settled or not</div>
          </div>
          <div>
            <div className="muted">Settled</div>
            <div className="stat-value">{summary.settled}</div>
            <div className="muted">{summary.overdue > 0 ? `${summary.overdue} overdue` : "none overdue"}</div>
          </div>
        </div>
      </div>

      {showNew && (
        <form className="card" onSubmit={createLoan} noValidate>
          <h3 style={{ marginTop: 0 }}>New loan</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            Recording a loan only adds it to this ledger. No account balance changes — when money actually moves
            in or out of an account, record that separately as an expense or income if you want it in your cash flow.
          </p>
          <div className="form-grid">
            <div>
              <label htmlFor="loan-person">Who did you lend to?</label>
              <input id="loan-person" value={newForm.person} onChange={(e) => setNewForm((f) => ({ ...f, person: e.target.value }))} placeholder="e.g. Mom, Sheshu…" autoFocus />
            </div>
            <div>
              <label htmlFor="loan-principal">Amount lent (₹)</label>
              <input id="loan-principal" type="number" min={0} step="0.01" inputMode="decimal" value={newForm.principal} onChange={(e) => setNewForm((f) => ({ ...f, principal: e.target.value }))} placeholder="0.00" />
            </div>
            <div>
              <label htmlFor="loan-start">Date lent</label>
              <input id="loan-start" type="date" value={newForm.start_date} onChange={(e) => setNewForm((f) => ({ ...f, start_date: e.target.value }))} />
            </div>
            <div>
              <label htmlFor="loan-due">Expected back (optional)</label>
              <input id="loan-due" type="date" value={newForm.due_date} onChange={(e) => setNewForm((f) => ({ ...f, due_date: e.target.value }))} />
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <label htmlFor="loan-note">Note (optional)</label>
              <input id="loan-note" value={newForm.note} onChange={(e) => setNewForm((f) => ({ ...f, note: e.target.value }))} placeholder="What was this for?" />
            </div>
          </div>
          {newErr && <div className="alert error" style={{ marginTop: 12 }}>{newErr}</div>}
          <div className="row" style={{ marginTop: 14 }}>
            <button type="button" className="btn" onClick={() => setShowNew(false)} disabled={newSaving}>Cancel</button>
            <button type="submit" className="btn primary" disabled={newSaving}>{newSaving ? "Recording…" : "Record loan"}</button>
          </div>
        </form>
      )}

      {loans.length > 0 && (
        <div className="chip-row" role="group" aria-label="Filter loans">
          {filterDef.map((f) => (
            <button key={f.key} type="button" className={`chip${filter === f.key ? " active" : ""}`} aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}>
              {f.label} <span className="chip-count">{f.count}</span>
            </button>
          ))}
        </div>
      )}

      {loans.length === 0 ? (
        <div className="empty">
          <p style={{ margin: "0 0 10px" }}>No loans yet. When you lend money to someone, record it here to track what’s still owed — without touching your account balances.</p>
          <button type="button" className="btn primary" onClick={() => setShowNew(true)}>+ Record a loan</button>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty">No loans match this filter.</div>
      ) : (
        visible.map((l) => {
          const open = expandedId === l.id;
          const editing = editingId === l.id;
          return (
            <div key={l.id} className="card loan-card">
              <div className="row row-wrap">
                <div style={{ minWidth: 0 }}>
                  <strong>{l.person}</strong>{" "}
                  {l.settled
                    ? <span className="pill income">Settled</span>
                    : l.overdue
                      ? <span className="pill expense">Overdue</span>
                      : <span className="pill warn">Pending</span>}
                  <br />
                  <span className="muted">
                    Lent {fmtMoney(l.principal)} on {fmtDate(l.start_date)}
                    {l.due_date ? ` · expected back ${fmtDate(l.due_date)}` : " · no return date set"}
                    {l.note ? ` · ${l.note}` : ""}
                  </span>
                </div>
                <div className="money-val" style={{ textAlign: "right" }}>
                  {l.settled ? (
                    <><strong style={{ color: "var(--green)" }}>{fmtMoney(l.principal)} repaid</strong><br /><span className="muted">fully settled</span></>
                  ) : (
                    <><strong style={{ color: "var(--amber)" }}>{fmtMoney(l.pending)}</strong><br /><span className="muted">still owed</span></>
                  )}
                </div>
              </div>

              <div className="progress" style={{ marginTop: 10 }} aria-label={`${l.pct_paid}% repaid`}>
                <div style={{ width: `${Math.min(100, Math.max(0, l.pct_paid))}%`, background: l.settled ? "var(--green)" : l.overdue ? "var(--red)" : "var(--accent)" }} />
              </div>
              <div className="row row-wrap" style={{ marginTop: 8 }}>
                <span className="muted">{fmtMoney(l.repaid)} of {fmtMoney(l.principal)} repaid · {l.pct_paid}%</span>
                <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {!l.settled && (
                    <button type="button" className="btn small" onClick={() => openLoan(l)} aria-expanded={open} aria-controls={`loan-${l.id}`}>
                      {open ? "Close repayment" : "Record repayment"}
                    </button>
                  )}
                  {l.payments.length > 0 && l.settled && (
                    <button type="button" className="btn small ghost" onClick={() => openLoan(l)} aria-expanded={open} aria-controls={`loan-${l.id}`}>
                      {open ? "Hide history" : "View history"}
                    </button>
                  )}
                  <button type="button" className="btn small ghost" onClick={() => (editing ? setEditingId(null) : startEdit(l))} aria-expanded={editing}>
                    {editing ? "Close edit" : "Edit"}
                  </button>
                  <button type="button" className="btn small ghost danger" onClick={() => removeLoan(l)} disabled={busyId === l.id}>
                    {busyId === l.id ? "Deleting…" : "Delete"}
                  </button>
                </span>
              </div>

              {editing && (
                <form className="ln-form" onSubmit={(e) => saveEdit(e, l)} noValidate>
                  <div>
                    <label htmlFor={`edit-person-${l.id}`}>Borrower</label>
                    <input id={`edit-person-${l.id}`} value={editForm.person} onChange={(e) => setEditForm((f) => ({ ...f, person: e.target.value }))} />
                  </div>
                  <div>
                    <label htmlFor={`edit-principal-${l.id}`}>Amount lent (₹)</label>
                    <input id={`edit-principal-${l.id}`} type="number" min={0} step="0.01" inputMode="decimal" value={editForm.principal} onChange={(e) => setEditForm((f) => ({ ...f, principal: e.target.value }))} />
                    <div className="muted" style={{ marginTop: 4 }}>At least {fmtMoney(l.repaid)} — the amount already repaid.</div>
                  </div>
                  <div>
                    <label htmlFor={`edit-start-${l.id}`}>Date lent</label>
                    <input id={`edit-start-${l.id}`} type="date" value={editForm.start_date} onChange={(e) => setEditForm((f) => ({ ...f, start_date: e.target.value }))} />
                  </div>
                  <div>
                    <label htmlFor={`edit-due-${l.id}`}>Expected back (blank = none)</label>
                    <input id={`edit-due-${l.id}`} type="date" value={editForm.due_date} onChange={(e) => setEditForm((f) => ({ ...f, due_date: e.target.value }))} />
                  </div>
                  <div style={{ gridColumn: "1 / -1" }}>
                    <label htmlFor={`edit-note-${l.id}`}>Note</label>
                    <input id={`edit-note-${l.id}`} value={editForm.note} onChange={(e) => setEditForm((f) => ({ ...f, note: e.target.value }))} />
                  </div>
                  <div className="ln-actions">
                    <button type="button" className="btn small ghost" onClick={() => setEditingId(null)} disabled={editSaving}>Cancel</button>
                    <button type="submit" className="btn primary small" disabled={editSaving}>{editSaving ? "Saving…" : "Save changes"}</button>
                  </div>
                  {editErr && <div className="alert error" style={{ gridColumn: "1 / -1" }}>{editErr}</div>}
                </form>
              )}

              {open && (
                <div id={`loan-${l.id}`} className="ln-history">
                  {!l.settled && (
                    <form className="ln-form" onSubmit={(e) => recordPayment(e, l)} noValidate>
                      <div>
                        <label htmlFor={`pay-amount-${l.id}`}>Amount repaid (₹)</label>
                        <input id={`pay-amount-${l.id}`} type="number" min={0} max={l.pending} step="0.01" inputMode="decimal"
                          value={payAmount} onChange={(e) => setPayAmount(e.target.value)} aria-describedby={`pay-hint-${l.id}`} />
                      </div>
                      <div>
                        <label htmlFor={`pay-date-${l.id}`}>Date</label>
                        <input id={`pay-date-${l.id}`} type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
                      </div>
                      <div>
                        <label htmlFor={`pay-note-${l.id}`}>Note (optional)</label>
                        <input id={`pay-note-${l.id}`} value={payNote} onChange={(e) => setPayNote(e.target.value)} placeholder="e.g. Cash, UPI…" />
                      </div>
                      <div className="ln-actions">
                        <span className="muted" id={`pay-hint-${l.id}`} style={{ marginRight: "auto", alignSelf: "center" }}>
                          Up to {fmtMoney(l.pending)} · any partial amount is fine · balances unchanged
                        </span>
                        <button type="button" className="btn small ghost" onClick={() => setExpandedId(null)} disabled={paySaving}>Cancel</button>
                        <button type="submit" className="btn primary small" disabled={paySaving}>
                          {paySaving ? "Recording…" : "Record repayment"}
                        </button>
                      </div>
                      {payErr && <div className="alert error" style={{ gridColumn: "1 / -1" }}>{payErr}</div>}
                    </form>
                  )}

                  {l.payments.length === 0 ? (
                    <p className="muted" style={{ margin: "4px 0 0" }}>No repayments recorded yet.</p>
                  ) : (
                    <div>
                      <h4 style={{ margin: "14px 0 4px" }}>Repayment history</h4>
                      {l.payments.map((p) => (
                        <div key={p.id} className="row" style={{ padding: "7px 0", borderTop: "1px solid var(--border-soft)" }}>
                          <div>
                            <strong>{fmtMoney(p.amount)}</strong>{" "}
                            <span className="muted">on {fmtDate(p.date)}{p.note ? ` · ${p.note}` : ""}</span>
                          </div>
                          <button type="button" className="btn small ghost danger" onClick={() => removePayment(l, p.id, p.amount)}
                            disabled={busyId === l.id} aria-label={`Remove ${fmtMoney(p.amount)} repayment on ${fmtDate(p.date)}`}>
                            Remove
                          </button>
                        </div>
                      ))}
                      <p className="muted" style={{ margin: "8px 0 0" }}>Removing a repayment makes that amount pending again. Nothing here affects account balances.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
