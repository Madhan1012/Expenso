from datetime import date
from typing import Optional
from fastapi import APIRouter
from ..database import get_conn

router = APIRouter(tags=["overview-reports"])


def _counts_toward_total(account: dict) -> bool:
    """The Bank Minimum Balance reserve is excluded from total-balance figures
    (it is still listed as an account and selectable on its own)."""
    if account["name"] == "Bank Minimum Balance":
        return False
    return (account["type"] or "").strip().lower() not in ("unuseable", "unusable")


@router.get("/overview")
def overview():
    conn = get_conn()
    try:
        accounts = [dict(r) for r in conn.execute("SELECT * FROM accounts ORDER BY id").fetchall()]
        total = sum(a["current_balance"] for a in accounts if _counts_toward_total(a))
        inc = conn.execute("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE kind='income'").fetchone()["s"]
        exp = conn.execute("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE kind='expense'").fetchone()["s"]
        today = date.today().isoformat()
        overdue = conn.execute("SELECT COUNT(*) c FROM deadlines WHERE done=0 AND due_date < ?", (today,)).fetchone()["c"]
        upcoming_rec = conn.execute("SELECT COUNT(*) c FROM recurring WHERE active=1").fetchone()["c"]
        return {
            "total_balance": total,
            "accounts": accounts,
            "total_income": inc,
            "total_expense": exp,
            "net": inc - exp,
            "overdue_deadlines": overdue,
            "active_recurring": upcoming_rec,
        }
    finally:
        conn.close()


@router.get("/reports/summary")
def report_summary(account_id: Optional[str] = None, start: Optional[str] = None, end: Optional[str] = None):
    conn = get_conn()
    try:
        filt = ""
        params: list = []
        use_account = account_id not in (None, "", "all")
        if use_account:
            filt += " AND t.account_id=?"
            params.append(int(account_id))
        if start:
            filt += " AND t.date >= ?"
            params.append(start)
        if end:
            filt += " AND t.date <= ?"
            params.append(end)

        inc = conn.execute(f"SELECT COALESCE(SUM(amount),0) s FROM transactions t WHERE kind='income'{filt}", params).fetchone()["s"]
        exp = conn.execute(f"SELECT COALESCE(SUM(amount),0) s FROM transactions t WHERE kind='expense'{filt}", params).fetchone()["s"]

        daily = conn.execute(
            f"""SELECT t.date AS d,
               SUM(CASE WHEN t.kind='income' THEN t.amount ELSE 0 END) AS income,
               SUM(CASE WHEN t.kind='expense' THEN t.amount ELSE 0 END) AS expense
               FROM transactions t WHERE 1=1{filt} GROUP BY t.date ORDER BY t.date""",
            params,
        ).fetchall()

        by_account = conn.execute(
            f"""SELECT a.id, a.name,
               SUM(CASE WHEN t.kind='income' THEN t.amount ELSE 0 END) AS income,
               SUM(CASE WHEN t.kind='expense' THEN t.amount ELSE 0 END) AS expense,
               COUNT(t.id) AS count
               FROM accounts a LEFT JOIN transactions t ON t.account_id=a.id
               AND 1=1 {'AND t.date >= ?' if start else ''} {'AND t.date <= ?' if end else ''}
               {'WHERE a.id=?' if use_account else ''}
               GROUP BY a.id, a.name ORDER BY a.id""",
            ([p for p in ([start] if start else []) + ([end] if end else []) + ([int(account_id)] if use_account else [])]),
        ).fetchall()

        by_category = conn.execute(
            f"""SELECT COALESCE(NULLIF(t.category,''),'General') AS category,
                   SUM(t.amount) AS expense, COUNT(t.id) AS count
                FROM transactions t WHERE t.kind='expense'{filt}
                GROUP BY category ORDER BY expense DESC""",
            params,
        ).fetchall()

        # balance trend: cumulative net over daily series (+ true per-day net)
        trend = []
        cum = 0.0
        for r in daily:
            daily_net = (r["income"] or 0) - (r["expense"] or 0)
            cum += daily_net
            trend.append({"date": r["d"], "income": r["income"] or 0, "expense": r["expense"] or 0, "net": cum, "daily_net": daily_net})

        if use_account:
            row = conn.execute("SELECT current_balance FROM accounts WHERE id=?", (int(account_id),)).fetchone()
            total_balance = row["current_balance"] if row else 0
        else:
            accounts = [dict(r) for r in conn.execute("SELECT * FROM accounts ORDER BY id").fetchall()]
            total_balance = sum(a["current_balance"] for a in accounts if _counts_toward_total(a))
        return {
            "total_income": inc,
            "total_expense": exp,
            "net": inc - exp,
            "total_balance": total_balance,
            "daily": trend,
            "by_account": [dict(r) for r in by_account],
            "by_category": [dict(r) for r in by_category],
        }
    finally:
        conn.close()


@router.get("/statements")
def statements(account_id: Optional[str] = None, start: Optional[str] = None, end: Optional[str] = None, limit: int = 1000):
    conn = get_conn()
    try:
        q = """SELECT t.*, a.name AS account_name FROM transactions t
               JOIN accounts a ON a.id=t.account_id WHERE 1=1"""
        params: list = []
        if account_id not in (None, "", "all"):
            q += " AND t.account_id=?"
            params.append(int(account_id))
        if start:
            q += " AND t.date >= ?"
            params.append(start)
        if end:
            q += " AND t.date <= ?"
            params.append(end)
        q += " ORDER BY t.date DESC, t.id DESC LIMIT ?"
        params.append(min(limit, 5000))
        return [dict(r) for r in conn.execute(q, params).fetchall()]
    finally:
        conn.close()
