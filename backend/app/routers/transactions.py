import sqlite3
from typing import Optional
from fastapi import APIRouter, HTTPException, Query
from ..database import get_conn, now_iso
from ..schemas import TransactionCreate, TransactionUpdate

router = APIRouter(prefix="/transactions", tags=["transactions"])


def _apply_balance(conn: sqlite3.Connection, account_id: int, kind: str, amount: float, sign: int = 1):
    delta = amount if kind == "income" else -amount
    cur = conn.execute("UPDATE accounts SET current_balance = current_balance + ? WHERE id=?", (sign * delta, account_id))
    if cur.rowcount == 0:
        raise HTTPException(404, "Account not found")


@router.get("")
def list_transactions(
    account_id: Optional[int] = None,
    kind: Optional[str] = None,
    category: Optional[str] = None,
    search: Optional[str] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    sort: str = Query(default="date", pattern="^(date|amount|created_at)$"),
    order: str = Query(default="desc", pattern="^(asc|desc)$"),
    limit: int = Query(default=500, le=2000),
):
    q = """SELECT t.*, a.name AS account_name FROM transactions t
           JOIN accounts a ON a.id = t.account_id WHERE 1=1"""
    params: list = []
    if account_id is not None:
        q += " AND t.account_id=?"
        params.append(account_id)
    if kind in ("income", "expense"):
        q += " AND t.kind=?"
        params.append(kind)
    if category:
        q += " AND COALESCE(NULLIF(t.category,''),'General')=?"
        params.append(category)
    if search:
        q += " AND t.name LIKE ?"
        params.append(f"%{search}%")
    if start:
        q += " AND t.date >= ?"
        params.append(start)
    if end:
        q += " AND t.date <= ?"
        params.append(end)
    q += f" ORDER BY t.{sort} {order.upper()}, t.id {order.upper()} LIMIT ?"
    params.append(limit)
    conn = get_conn()
    try:
        rows = conn.execute(q, params).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


@router.post("", status_code=201)
def create_transaction(payload: TransactionCreate):
    conn = get_conn()
    try:
        acc = conn.execute("SELECT id FROM accounts WHERE id=?", (payload.account_id,)).fetchone()
        if not acc:
            raise HTTPException(404, "Account not found")
        cur = conn.execute(
            "INSERT INTO transactions (account_id, kind, name, amount, date, category, created_at) VALUES (?,?,?,?,?,?,?)",
            (payload.account_id, payload.kind, payload.name.strip(), payload.amount, payload.date.isoformat(), payload.category.strip() or "General", now_iso()),
        )
        _apply_balance(conn, payload.account_id, payload.kind, payload.amount, 1)
        conn.commit()
        row = conn.execute(
            "SELECT t.*, a.name AS account_name FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE t.id=?",
            (cur.lastrowid,),
        ).fetchone()
        return dict(row)
    finally:
        conn.close()


@router.patch("/{tx_id}")
def update_transaction(tx_id: int, payload: TransactionUpdate):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM transactions WHERE id=?", (tx_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Transaction not found")
        new = {
            "account_id": payload.account_id if payload.account_id is not None else row["account_id"],
            "kind": payload.kind or row["kind"],
            "name": payload.name.strip() if payload.name else row["name"],
            "amount": payload.amount if payload.amount is not None else row["amount"],
            "date": payload.date.isoformat() if payload.date else row["date"],
            "category": (payload.category.strip() or "General") if payload.category else (row["category"] if "category" in row.keys() else "General"),
        }
        acc = conn.execute("SELECT id FROM accounts WHERE id=?", (new["account_id"],)).fetchone()
        if not acc:
            raise HTTPException(404, "Account not found")
        # Reverse the old balance effect, then apply the new one (one DB transaction).
        _apply_balance(conn, row["account_id"], row["kind"], row["amount"], -1)
        _apply_balance(conn, new["account_id"], new["kind"], new["amount"], 1)
        conn.execute(
            "UPDATE transactions SET account_id=?, kind=?, name=?, amount=?, date=?, category=? WHERE id=?",
            (new["account_id"], new["kind"], new["name"], new["amount"], new["date"], new["category"], tx_id),
        )
        conn.commit()
        updated = conn.execute(
            "SELECT t.*, a.name AS account_name FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE t.id=?",
            (tx_id,),
        ).fetchone()
        return dict(updated)
    finally:
        conn.close()


@router.delete("/{tx_id}")
def delete_transaction(tx_id: int):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM transactions WHERE id=?", (tx_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Transaction not found")
        conn.execute("DELETE FROM transactions WHERE id=?", (tx_id,))
        _apply_balance(conn, row["account_id"], row["kind"], row["amount"], -1)
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
