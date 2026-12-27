from datetime import date
from typing import Optional
from fastapi import APIRouter, HTTPException
from ..database import get_conn, now_iso
from ..schemas import DeadlineCreate, DeadlineUpdate

router = APIRouter(prefix="/deadlines", tags=["deadlines"])


@router.get("")
def list_deadlines(status: Optional[str] = None):
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM deadlines ORDER BY due_date").fetchall()
        out = [dict(r) for r in rows]
    finally:
        conn.close()
    today = date.today().isoformat()
    for d in out:
        d["overdue"] = (d["due_date"] < today and not d["done"])
    if status == "upcoming":
        out = [d for d in out if not d["done"] and d["due_date"] >= today]
    elif status == "overdue":
        out = [d for d in out if d["overdue"]]
    return out


@router.post("", status_code=201)
def create_deadline(payload: DeadlineCreate):
    conn = get_conn()
    try:
        cur = conn.execute(
            "INSERT INTO deadlines (title, description, amount, due_date, done, created_at) VALUES (?,?,?,?,0,?)",
            (payload.title.strip(), payload.description.strip(), payload.amount, payload.due_date.isoformat(), now_iso()),
        )
        conn.commit()
        return dict(conn.execute("SELECT * FROM deadlines WHERE id=?", (cur.lastrowid,)).fetchone())
    finally:
        conn.close()


@router.patch("/{did}")
def update_deadline(did: int, payload: DeadlineUpdate):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM deadlines WHERE id=?", (did,)).fetchone()
        if not row:
            raise HTTPException(404, "Deadline not found")
        d = dict(row)
        if payload.done is not None:
            d["done"] = 1 if payload.done else 0
        if payload.title is not None:
            d["title"] = payload.title
        if payload.description is not None:
            d["description"] = payload.description
        if payload.amount is not None:
            d["amount"] = payload.amount
        if payload.due_date is not None:
            d["due_date"] = payload.due_date.isoformat()
        conn.execute(
            "UPDATE deadlines SET title=?, description=?, amount=?, due_date=?, done=? WHERE id=?",
            (d["title"], d["description"], d["amount"], d["due_date"], d["done"], did),
        )
        conn.commit()
        return dict(conn.execute("SELECT * FROM deadlines WHERE id=?", (did,)).fetchone())
    finally:
        conn.close()


@router.delete("/{did}")
def delete_deadline(did: int):
    conn = get_conn()
    try:
        conn.execute("DELETE FROM deadlines WHERE id=?", (did,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()
