import sqlite3
from fastapi import APIRouter, HTTPException
from ..database import get_conn, now_iso
from ..schemas import AccountCreate

router = APIRouter(prefix="/accounts", tags=["accounts"])


def _row_to_dict(r: sqlite3.Row) -> dict:
    return dict(r)


@router.get("")
def list_accounts():
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM accounts ORDER BY id").fetchall()
        return [_row_to_dict(r) for r in rows]
    finally:
        conn.close()


@router.post("", status_code=201)
def create_account(payload: AccountCreate):
    conn = get_conn()
    try:
        cur = conn.execute(
            "INSERT INTO accounts (name, type, opening_balance, current_balance, created_at) VALUES (?,?,?,?,?)",
            (payload.name.strip(), payload.type.strip(), payload.opening_balance, payload.opening_balance, now_iso()),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM accounts WHERE id=?", (cur.lastrowid,)).fetchone()
        return _row_to_dict(row)
    finally:
        conn.close()


@router.get("/{account_id}")
def get_account(account_id: int):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM accounts WHERE id=?", (account_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Account not found")
        return _row_to_dict(row)
    finally:
        conn.close()


@router.delete("/{account_id}")
def delete_account(account_id: int):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM accounts WHERE id=?", (account_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Account not found")
        count = conn.execute("SELECT COUNT(*) c FROM transactions WHERE account_id=?", (account_id,)).fetchone()["c"]
        if count > 0:
            raise HTTPException(400, "Cannot delete account with transactions. Delete its transactions first.")
        conn.execute("DELETE FROM recurring WHERE account_id=?", (account_id,))
        conn.execute("DELETE FROM accounts WHERE id=?", (account_id,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
