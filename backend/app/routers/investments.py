import re

from fastapi import APIRouter, HTTPException

from ..database import get_conn, now_iso
from ..schemas import InvestmentCreate, InvestmentUpdate, INVESTMENT_TYPES

router = APIRouter(prefix="/investments", tags=["investments"])


def _check_type(t: str) -> str:
    t = (t or "Other").strip()
    if t not in INVESTMENT_TYPES:
        raise HTTPException(422, f"type must be one of: {', '.join(INVESTMENT_TYPES)}")
    return t


def _paise(n: float) -> float:
    """Money is stored to the paise, so 1423.39 survives the round trip exactly."""
    return round(float(n), 2)


def _parse_tx_ids(raw) -> list[int]:
    ids: list[int] = []
    for part in str(raw or "").split(","):
        part = part.strip()
        if part.isdigit():
            ids.append(int(part))
    return ids


def _enrich(row) -> dict:
    inv = dict(row)
    invested = float(inv["invested"] or 0)
    current = float(inv["current_value"] or 0)
    gain = round(current - invested, 2)
    inv["gain"] = gain
    inv["gain_pct"] = round(gain / invested * 100, 2) if invested else None
    inv["source_tx_ids"] = _parse_tx_ids(inv.get("source_tx_ids"))
    inv["synced_from_expenses"] = bool(inv["source_tx_ids"])
    return inv


def _guess_type(name: str) -> str:
    low = (name or "").lower()
    if "sip" in low:
        return "SIP"
    if "mutual" in low or "index fund" in low or "etf" in low:
        return "Mutual Fund"
    if any(k in low for k in ("stock", "share", "zerodha", "groww", "nse", "bse")):
        return "Stock"
    if "ipo" in low:
        return "IPO"
    if "ppf" in low or "epf" in low or "pf" in low:
        return "PPF/EPF"
    if "gold" in low:
        return "Gold"
    if re.search(r"\bfd\b", low):
        return "FD"
    if "bond" in low:
        return "Bond"
    return "Other"


def _expense_groups(conn) -> list[dict]:
    """Investment purchases logged as expenses, grouped by transaction name."""
    rows = conn.execute(
        """SELECT id, name, amount, date FROM transactions
            WHERE kind='expense' AND LOWER(TRIM(category))='investment'
            ORDER BY date, id"""
    ).fetchall()
    groups: dict[str, dict] = {}
    for r in rows:
        name = (r["name"] or "").strip() or "Investment"
        g = groups.setdefault(name.lower(), {
            "name": name, "ids": [], "amounts": {}, "total": 0.0, "count": 0,
            "first_date": r["date"], "last_date": r["date"],
        })
        g["ids"].append(r["id"])
        g["amounts"][r["id"]] = round(float(r["amount"]), 2)
        g["total"] = round(g["total"] + float(r["amount"]), 2)
        g["count"] += 1
        g["first_date"] = min(g["first_date"], r["date"])
        g["last_date"] = max(g["last_date"], r["date"])
    return list(groups.values())


def _expense_overview(conn, items: list[dict]) -> dict:
    linked: dict[int, int] = {}
    for inv in items:
        for tx_id in inv.get("source_tx_ids", []):
            linked[tx_id] = inv["id"]
    groups = []
    for g in _expense_groups(conn):
        inv_id = next((linked[i] for i in g["ids"] if i in linked), None)
        groups.append({
            "name": g["name"], "total": g["total"], "count": g["count"],
            "first_date": g["first_date"], "last_date": g["last_date"],
            "investment_id": inv_id,
        })
    groups.sort(key=lambda g: (-g["total"], g["name"].lower()))
    return {
        "total": round(sum(g["total"] for g in groups), 2),
        "count": sum(g["count"] for g in groups),
        "groups": groups,
    }


@router.get("")
def list_investments():
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM investments ORDER BY id").fetchall()
        items = [_enrich(r) for r in rows]
        total_invested = round(sum(i["invested"] for i in items), 2)
        total_current = round(sum(i["current_value"] for i in items), 2)
        summary = {
            "count": len(items),
            "total_invested": total_invested,
            "total_current": total_current,
            "total_gain": round(total_current - total_invested, 2),
            "gain_pct": round((total_current - total_invested) / total_invested * 100, 2) if total_invested else None,
            "monthly_total": round(sum(i["monthly_contribution"] for i in items), 2),
        }
        by_type: dict[str, dict] = {}
        for i in items:
            b = by_type.setdefault(i["type"], {"type": i["type"], "invested": 0.0, "current": 0.0, "count": 0})
            b["invested"] += i["invested"]
            b["current"] += i["current_value"]
            b["count"] += 1
        return {
            "investments": items, "summary": summary, "by_type": list(by_type.values()),
            "from_expenses": _expense_overview(conn, items),
        }
    finally:
        conn.close()


@router.post("/sync-expenses")
def sync_expenses():
    """Sync holdings from expense transactions categorised 'Investment'.

    Expenses are grouped by name. A linked holding's invested amount is reset
    to the group's expense total (its current value is left for the user to
    edit); a new holding starts at invested == current. Re-running is
    idempotent — links (source_tx_ids) prevent duplicates, deleted expenses
    are pruned, and an unlinked manual holding with the same name is linked
    instead of duplicated.
    """
    conn = get_conn()
    try:
        groups = _expense_groups(conn)
        amounts = {tx_id: amt for g in groups for tx_id, amt in g["amounts"].items()}
        valid_ids = set(amounts)
        rows = [dict(r) for r in conn.execute("SELECT * FROM investments ORDER BY id").fetchall()]

        created = updated = linked_existing = unlinked = 0
        touched: set[int] = set()

        # Prune links to expenses that no longer exist / are no longer investments.
        for inv in rows:
            ids = _parse_tx_ids(inv.get("source_tx_ids"))
            if not ids:
                continue
            keep = [i for i in ids if i in valid_ids]
            if len(keep) == len(ids):
                continue
            invested = round(sum(amounts[i] for i in keep), 2) if keep else inv["invested"]
            conn.execute(
                "UPDATE investments SET source_tx_ids=?, invested=?, updated_at=? WHERE id=?",
                (",".join(str(i) for i in keep), _paise(invested), now_iso(), inv["id"]),
            )
            inv["source_tx_ids"] = ",".join(str(i) for i in keep)
            if not keep:
                unlinked += 1

        by_tx: dict[int, dict] = {}
        by_name: dict[str, dict] = {}
        for inv in rows:
            by_name.setdefault((inv["name"] or "").strip().lower(), inv)
            for tx_id in _parse_tx_ids(inv.get("source_tx_ids")):
                by_tx.setdefault(tx_id, inv)

        for g in groups:
            target = next((by_tx[i] for i in g["ids"] if i in by_tx), None)
            link_ids = ",".join(str(i) for i in g["ids"])
            if target is not None:
                conn.execute(
                    "UPDATE investments SET source_tx_ids=?, invested=?, updated_at=? WHERE id=?",
                    (link_ids, _paise(g["total"]), now_iso(), target["id"]),
                )
                updated += 1
                touched.add(target["id"])
            elif (match := by_name.get(g["name"].lower())) is not None:
                conn.execute(
                    "UPDATE investments SET source_tx_ids=?, invested=?, updated_at=? WHERE id=?",
                    (link_ids, _paise(g["total"]), now_iso(), match["id"]),
                )
                linked_existing += 1
                touched.add(match["id"])
                by_tx.update({i: match for i in g["ids"]})
            else:
                now = now_iso()
                cur = conn.execute(
                    """INSERT INTO investments (name, type, invested, current_value, monthly_contribution,
                       expected_return, start_date, notes, source_tx_ids, created_at, updated_at)
                       VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        g["name"], _guess_type(g["name"]), _paise(g["total"]), _paise(g["total"]),
                        0, 0, g["first_date"],
                        f"Synced from Expenses (Investment) · {g['count']} transaction"
                        f"{'s' if g['count'] != 1 else ''}. Edit the current value to track gains.",
                        link_ids, now, now,
                    ),
                )
                created += 1
                by_tx.update({i: {"id": cur.lastrowid} for i in g["ids"]})

        conn.commit()
        return {
            "ok": True, "created": created, "updated": updated,
            "linked_existing": linked_existing, "unlinked": unlinked,
            "groups": len(groups), "tx_count": len(valid_ids),
            "total": round(sum(g["total"] for g in groups), 2),
        }
    finally:
        conn.close()


@router.post("", status_code=201)
def create_investment(payload: InvestmentCreate):
    itype = _check_type(payload.type)
    conn = get_conn()
    try:
        now = now_iso()
        cur = conn.execute(
            """INSERT INTO investments (name, type, invested, current_value, monthly_contribution,
               expected_return, start_date, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                payload.name.strip(), itype, _paise(payload.invested), _paise(payload.current_value),
                _paise(payload.monthly_contribution), round(payload.expected_return, 2),
                payload.start_date.isoformat() if payload.start_date else None,
                payload.notes.strip(), now, now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM investments WHERE id=?", (cur.lastrowid,)).fetchone()
        return _enrich(row)
    finally:
        conn.close()


@router.patch("/{inv_id}")
def update_investment(inv_id: int, payload: InvestmentUpdate):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM investments WHERE id=?", (inv_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Investment not found")
        vals = {
            "name": payload.name.strip() if payload.name else row["name"],
            "type": _check_type(payload.type) if payload.type is not None else row["type"],
            "invested": _paise(payload.invested) if payload.invested is not None else row["invested"],
            "current_value": _paise(payload.current_value) if payload.current_value is not None else row["current_value"],
            "monthly_contribution": (
                _paise(payload.monthly_contribution) if payload.monthly_contribution is not None else row["monthly_contribution"]
            ),
            "expected_return": round(payload.expected_return, 2) if payload.expected_return is not None else row["expected_return"],
            "start_date": payload.start_date.isoformat() if payload.start_date else row["start_date"],
            "notes": payload.notes.strip() if payload.notes is not None else row["notes"],
        }
        conn.execute(
            """UPDATE investments SET name=?, type=?, invested=?, current_value=?, monthly_contribution=?,
               expected_return=?, start_date=?, notes=?, updated_at=? WHERE id=?""",
            (*vals.values(), now_iso(), inv_id),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM investments WHERE id=?", (inv_id,)).fetchone()
        return _enrich(updated)
    finally:
        conn.close()


@router.delete("/{inv_id}")
def delete_investment(inv_id: int):
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM investments WHERE id=?", (inv_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(404, "Investment not found")
        return {"ok": True}
    finally:
        conn.close()
