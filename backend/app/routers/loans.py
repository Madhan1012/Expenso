"""Loans ledger.

Loans are tracked completely separately from accounts and transactions: creating
a loan or recording a repayment never changes an account balance, income,
expense, reports or budgets. It is a standalone record of money lent out and
money repaid.
"""
import sqlite3
from datetime import date

from fastapi import APIRouter, HTTPException

from ..database import get_conn, now_iso
from ..schemas import LoanCreate, LoanPaymentCreate, LoanUpdate

router = APIRouter(prefix="/loans", tags=["loans"])

PENDING_EPSILON = 0.005


def _fetch_payments(conn: sqlite3.Connection, loan_id: int) -> list[dict]:
    rows = conn.execute(
        "SELECT * FROM loan_payments WHERE loan_id=? ORDER BY date DESC, id DESC",
        (loan_id,),
    ).fetchall()
    return [dict(r) for r in rows]


def _fetch_loan(conn: sqlite3.Connection, loan_id: int):
    return conn.execute("SELECT * FROM loans WHERE id=?", (loan_id,)).fetchone()


def _enrich(row, payments: list[dict]) -> dict:
    loan = dict(row)
    principal = round(float(loan["principal"]), 2)
    repaid = round(sum(float(p["amount"]) for p in payments), 2)
    pending = round(principal - repaid, 2)
    due = loan.get("due_date")
    today = date.today().isoformat()
    return {
        **loan,
        "principal": principal,
        "repaid": repaid,
        "pending": pending,
        "pct_paid": round(repaid / principal * 100, 1) if principal else 0.0,
        "settled": pending <= PENDING_EPSILON,
        "overdue": bool(pending > PENDING_EPSILON and due and due < today),
        "payments": payments,
    }


def _summary(loans: list[dict]) -> dict:
    active = [l for l in loans if not l["settled"]]
    return {
        "count": len(loans),
        "active": len(active),
        "settled": len(loans) - len(active),
        "overdue": sum(1 for l in active if l["overdue"]),
        "principal_total": round(sum(l["principal"] for l in loans), 2),
        "repaid_total": round(sum(l["repaid"] for l in loans), 2),
        "pending_total": round(sum(l["pending"] for l in active), 2),
    }


def _check_dates(start: str, due: str | None) -> None:
    if due and due < start:
        raise HTTPException(422, "The due date can’t be before the loan date")


def _validate_principal(principal: float, repaid: float) -> float:
    principal = round(principal, 2)
    if principal + PENDING_EPSILON < repaid:
        raise HTTPException(422, f"Principal can’t be less than the {repaid:.2f} already repaid")
    return principal


def _order(loans: list[dict]) -> list[dict]:
    return sorted(
        loans,
        key=lambda l: (l["settled"], -(l["pending"] or 0), l["due_date"] or "9999-12-31", l["start_date"]),
    )


@router.get("")
def list_loans():
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM loans ORDER BY id").fetchall()
        payments: dict[int, list[dict]] = {}
        for p in conn.execute("SELECT * FROM loan_payments ORDER BY date DESC, id DESC").fetchall():
            payments.setdefault(p["loan_id"], []).append(dict(p))
        loans = _order([_enrich(r, payments.get(r["id"], [])) for r in rows])
        return {"loans": loans, "summary": _summary(loans)}
    finally:
        conn.close()


@router.get("/{loan_id}")
def get_loan(loan_id: int):
    conn = get_conn()
    try:
        row = _fetch_loan(conn, loan_id)
        if not row:
            raise HTTPException(404, "Loan not found")
        return _enrich(row, _fetch_payments(conn, loan_id))
    finally:
        conn.close()


@router.post("", status_code=201)
def create_loan(payload: LoanCreate):
    start = payload.start_date.isoformat()
    due = payload.due_date.isoformat() if payload.due_date else None
    _check_dates(start, due)
    now = now_iso()
    conn = get_conn()
    try:
        cur = conn.execute(
            """INSERT INTO loans (person, principal, start_date, due_date, note, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?)""",
            (payload.person.strip(), round(payload.principal, 2), start, due,
             payload.note.strip(), now, now),
        )
        conn.commit()
        row = _fetch_loan(conn, cur.lastrowid)
        return _enrich(row, [])
    finally:
        conn.close()


@router.patch("/{loan_id}")
def update_loan(loan_id: int, payload: LoanUpdate):
    conn = get_conn()
    try:
        row = _fetch_loan(conn, loan_id)
        if not row:
            raise HTTPException(404, "Loan not found")
        payments = _fetch_payments(conn, loan_id)
        repaid = round(sum(float(p["amount"]) for p in payments), 2)

        person = payload.person.strip() if payload.person is not None else row["person"]
        principal = (
            _validate_principal(payload.principal, repaid)
            if payload.principal is not None
            else round(float(row["principal"]), 2)
        )
        start = payload.start_date.isoformat() if payload.start_date is not None else row["start_date"]
        if "due_date" in payload.model_fields_set:
            due = payload.due_date.isoformat() if payload.due_date else None
        else:
            due = row["due_date"]
        note = payload.note.strip() if payload.note is not None else row["note"]
        _check_dates(start, due)

        conn.execute(
            """UPDATE loans SET person=?, principal=?, start_date=?, due_date=?, note=?, updated_at=?
               WHERE id=?""",
            (person, principal, start, due, note, now_iso(), loan_id),
        )
        conn.commit()
        return _enrich(_fetch_loan(conn, loan_id), payments)
    finally:
        conn.close()


@router.delete("/{loan_id}")
def delete_loan(loan_id: int):
    conn = get_conn()
    try:
        row = _fetch_loan(conn, loan_id)
        if not row:
            raise HTTPException(404, "Loan not found")
        payments = conn.execute("SELECT COUNT(*) c FROM loan_payments WHERE loan_id=?", (loan_id,)).fetchone()["c"]
        conn.execute("DELETE FROM loans WHERE id=?", (loan_id,))
        conn.commit()
        return {"ok": True, "payments_deleted": payments}
    finally:
        conn.close()


@router.post("/{loan_id}/payments", status_code=201)
def add_payment(loan_id: int, payload: LoanPaymentCreate):
    conn = get_conn()
    try:
        row = _fetch_loan(conn, loan_id)
        if not row:
            raise HTTPException(404, "Loan not found")
        payments = _fetch_payments(conn, loan_id)
        current = _enrich(row, payments)
        amount = round(payload.amount, 2)
        if amount > current["pending"] + PENDING_EPSILON:
            raise HTTPException(
                422,
                f"Repayment can’t exceed the {current['pending']:.2f} still pending",
            )
        conn.execute(
            "INSERT INTO loan_payments (loan_id, amount, date, note, created_at) VALUES (?,?,?,?,?)",
            (loan_id, amount, payload.date.isoformat(), payload.note.strip(), now_iso()),
        )
        conn.commit()
        return _enrich(_fetch_loan(conn, loan_id), _fetch_payments(conn, loan_id))
    finally:
        conn.close()


@router.delete("/{loan_id}/payments/{payment_id}")
def delete_payment(loan_id: int, payment_id: int):
    conn = get_conn()
    try:
        if not _fetch_loan(conn, loan_id):
            raise HTTPException(404, "Loan not found")
        cur = conn.execute(
            "DELETE FROM loan_payments WHERE id=? AND loan_id=?", (payment_id, loan_id)
        )
        if cur.rowcount == 0:
            raise HTTPException(404, "Repayment not found")
        conn.commit()
        return _enrich(_fetch_loan(conn, loan_id), _fetch_payments(conn, loan_id))
    finally:
        conn.close()
