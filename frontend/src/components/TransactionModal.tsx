import { useEffect, useState } from "react";
import {
  api, todayISO, EXPENSE_CATEGORIES, INCOME_CATEGORIES,
  type Account, type Tx,
} from "../api/client";

export default function TransactionModal({
  open, onClose, onSaved, defaultKind = "expense", editing = null,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  defaultKind?: string;
  editing?: Tx | null;
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [form, setForm] = useState({ account_id: 0, kind: defaultKind, name: "", amount: "", date: todayISO(), category: "General" });
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErr("");
    if (editing) {
      setForm({
        account_id: editing.account_id,
        kind: editing.kind,
        name: editing.name,
        amount: String(editing.amount),
        date: editing.date,
        category: editing.category?.trim() || "General",
      });
    } else {
      setForm({ account_id: 0, kind: defaultKind, name: "", amount: "", date: todayISO(), category: "General" });
    }
    api.accounts().then(setAccounts).catch(() => {});
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, defaultKind, editing, onClose]);

  if (!open) return null;
  const set = (k: string, v: string | number) => setForm((f) => ({ ...f, [k]: v }));
  const setKind = (kind: string) => setForm((f) => ({ ...f, kind, category: "General" }));
  const categories = form.kind === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    setErr("");
    if (!form.account_id) return setErr("Select an account.");
    if (!form.name.trim()) return setErr("Enter a name.");
    if (!(Number(form.amount) > 0)) return setErr("Amount must be greater than 0.");
    setSaving(true);
    const payload = {
      account_id: Number(form.account_id),
      kind: form.kind,
      name: form.name.trim(),
      amount: Number(form.amount),
      date: form.date,
      category: form.category.trim() || "General",
    };
    try {
      if (editing) await api.updateTransaction(editing.id, payload);
      else await api.createTransaction(payload);
      onSaved();
      onClose();
    } catch (err2) {
      setErr(err2 instanceof Error ? err2.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <form onSubmit={save}>
          <div className="row">
            <h2 style={{ margin: 0 }}>{editing ? "Edit transaction" : "Add transaction"}</h2>
            <button type="button" className="btn ghost small" onClick={onClose} aria-label="Close">✕</button>
          </div>
          <div style={{ height: 12 }} />
          <div className="seg" role="tablist" aria-label="Transaction type" style={{ marginBottom: 12 }}>
            <button type="button" className={form.kind === "expense" ? "active expense" : ""} onClick={() => setKind("expense")}>Expense</button>
            <button type="button" className={form.kind === "income" ? "active income" : ""} onClick={() => setKind("income")}>Income</button>
          </div>
          <div className="form-grid">
            <div>
              <label htmlFor="tx-account">Account</label>
              <select id="tx-account" value={form.account_id} onChange={(e) => set("account_id", Number(e.target.value))}>
                <option value={0}>Select…</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="tx-date">Date</label>
              <input id="tx-date" type="date" value={form.date} onChange={(e) => set("date", e.target.value)} />
            </div>
            <div>
              <label htmlFor="tx-name">Name</label>
              <input id="tx-name" autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Groceries" />
            </div>
            <div>
              <label htmlFor="tx-amount">Amount (₹)</label>
              <input id="tx-amount" type="number" min="0" step="0.01" inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0" />
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <label htmlFor="tx-category">Category</label>
              <input
                id="tx-category" list="tx-categories" value={form.category}
                onChange={(e) => set("category", e.target.value)} placeholder="General"
              />
              <datalist id="tx-categories">
                {categories.map((c) => <option key={c} value={c} />)}
              </datalist>
            </div>
          </div>
          {accounts.length === 0 && (
            <p className="muted" style={{ marginTop: 10 }}>No accounts yet — <a href="/accounts" style={{ color: "var(--accent)", fontWeight: 600 }}>create one first</a>.</p>
          )}
          {err && <p className="alert error" style={{ marginTop: 12 }}>{err}</p>}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn primary" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Save"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
