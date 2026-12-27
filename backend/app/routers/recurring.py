import sqlite3
from datetime import date
from fastapi import APIRouter, HTTPException
from ..database import get_conn, now_iso
from ..schemas import RecurringCreate, RecurringUpdate
from ..recurring_engine import step

router = APIRouter(prefix="/recurring", tags=["recurring"])


def _generate_due(conn: sqlite3.Connection, today: str) -> int:
    """Generate transactions for all active recurring items due on/before today. Returns count created."""
    rows = conn.execute("SELECT * FROM recurring WHERE active=1 AND next_due <= ?", (today,)).fetchall()
    created = 0
    for r in rows:
        next_due = r["next_due"]
        guard = 0
        while next_due <= today and guard < 365:
            guard += 1
            exists = conn.execute(
                "SELECT id FROM transactions WHERE recurring_id=? AND date=?",
                (r["id"], next_due),
            ).fetchone()
            if not exists:
                category = r["category"] if "category" in r.keys() and r["category"] else "General"
                conn.execute(
                    "INSERT INTO transactions (account_id, kind, name, amount, date, category, recurring_id, created_at) VALUES (?,?,?,?,?,?,?,?)",
                    (r["account_id"], r["kind"], r["title"], r["amount"], next_due, category, r["id"], now_iso()),
                )
                delta = r["amount"] if r["kind"] == "income" else -r["amount"]
                conn.execute("UPDATE accounts SET current_balance = current_balance + ? WHERE id=?", (delta, r["account_id"]))
                created += 1
            conn.execute(
                "UPDATE recurring SET last_generated=?, next_due=? WHERE id=?",
                (next_due, step(r["recurrence"], date.fromisoformat(next_due)).isoformat(), r["id"]),
            )
            row = conn.execute("SELECT next_due FROM recurring WHERE id=?", (r["id"],)).fetchone()
            next_due = row["next_due"]
    return created


@router.get("")
def list_recurring(run_due: bool = True):
    conn = get_conn()
    try:
        if run_due:
            _generate_due(conn, date.today().isoformat())
            conn.commit()
        rows = conn.execute(
            """SELECT r.*, a.name AS account_name FROM recurring r
               JOIN accounts a ON a.id=r.account_id ORDER BY r.next_due"""
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@router.get("/upcoming")
def upcoming(limit: int = 20):
    conn = get_conn()
    try:
        _generate_due(conn, date.today().isoformat())
        conn.commit()
        rows = conn.execute(
            """SELECT r.*, a.name AS account_name FROM recurring r
               JOIN accounts a ON a.id=r.account_id WHERE r.active=1
               ORDER BY r.next_due LIMIT ?""",
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@router.post("", status_code=201)
def create_recurring(payload: RecurringCreate):
    conn = get_conn()
    try:
        acc = conn.execute("SELECT id FROM accounts WHERE id=?", (payload.account_id,)).fetchone()
        if not acc:
            raise HTTPException(404, "Account not found")
        cur = conn.execute(
            """INSERT INTO recurring (account_id, title, amount, kind, category, start_date, recurrence, next_due, active, created_at)
               VALUES (?,?,?,?,?,?,?,?,1,?)""",
            (payload.account_id, payload.title.strip(), payload.amount, payload.kind,
             payload.category.strip() or "General",
             payload.start_date.isoformat(), payload.recurrence, payload.start_date.isoformat(), now_iso()),
        )
        _generate_due(conn, date.today().isoformat())
        conn.commit()
        row = conn.execute("SELECT * FROM recurring WHERE id=?", (cur.lastrowid,)).fetchone()
        return dict(row)
    finally:
        conn.close()


@router.post("/{rid}/generate-due")
def generate_due(rid: int):
    conn = get_conn()
    try:
        _generate_due(conn, date.today().isoformat())
        conn.commit()
        row = conn.execute("SELECT * FROM recurring WHERE id=?", (rid,)).fetchone()
        if not row:
            raise HTTPException(404, "Recurring payment not found")
        return dict(row)
    finally:
        conn.close()


@router.patch("/{rid}")
def update_recurring(rid: int, payload: RecurringUpdate):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM recurring WHERE id=?", (rid,)).fetchone()
        if not row:
            raise HTTPException(404, "Recurring payment not found")
        if payload.active is not None:
            conn.execute("UPDATE recurring SET active=? WHERE id=?", (1 if payload.active else 0, rid))
            conn.commit()
        return dict(conn.execute("SELECT * FROM recurring WHERE id=?", (rid,)).fetchone())
    finally:
        conn.close()


@router.delete("/{rid}")
def delete_recurring(rid: int):
    conn = get_conn()
    try:
        conn.execute("DELETE FROM recurring WHERE id=?", (rid,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
