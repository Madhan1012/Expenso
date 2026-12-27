import calendar
import json
import re
from datetime import date
from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from ..database import get_conn, now_iso
from ..schemas import BudgetCreate, BudgetUpdate, BudgetPeriodUpsert, SimPlanCreate, SimPlanUpdate

router = APIRouter(prefix="/budgets", tags=["budgets"])

MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _month_bounds(month: str) -> tuple[str, str]:
    y, m = int(month[:4]), int(month[5:7])
    days = calendar.monthrange(y, m)[1]
    return f"{month}-01", f"{month}-{days:02d}"


def _valid_month(month: str) -> None:
    if not MONTH_RE.match(month or ""):
        raise HTTPException(422, "month must be YYYY-MM")


def _resolve_range(month=None, start=None, end=None) -> tuple[str, str]:
    """Explicit period wins; otherwise fall back to a calendar month."""
    if start is not None or end is not None:
        if start is None or end is None:
            raise HTTPException(422, "start and end must be given together")
        s = start.isoformat() if isinstance(start, date) else str(start)
        e = end.isoformat() if isinstance(end, date) else str(end)
        try:
            ds, de = date.fromisoformat(s), date.fromisoformat(e)
        except ValueError:
            raise HTTPException(422, "dates must be YYYY-MM-DD")
        if de < ds:
            raise HTTPException(422, "end date must be on or after start date")
        if (de - ds).days > 366:
            raise HTTPException(422, "budget period cannot exceed 366 days")
        return s, e
    month = month or date.today().isoformat()[:7]
    _valid_month(month)
    return _month_bounds(month)


def _row_range(b: dict) -> tuple[str, str]:
    if b.get("start_date") and b.get("end_date"):
        return b["start_date"], b["end_date"]
    return _month_bounds(b["month"])


def _dup_exists(conn, start, end, category, account_id, exclude_id=None) -> bool:
    q = "SELECT id FROM budgets WHERE start_date=? AND end_date=? AND category=?"
    params: list = [start, end, category]
    if account_id is None:
        q += " AND account_id IS NULL"
    else:
        q += " AND account_id=?"
        params.append(account_id)
    if exclude_id is not None:
        q += " AND id!=?"
        params.append(exclude_id)
    return conn.execute(q, params).fetchone() is not None


def _spent(conn, start: str, end: str, category: str, account_id) -> tuple[float, int]:
    q = "SELECT COALESCE(SUM(amount),0) s, COUNT(*) c FROM transactions WHERE kind='expense' AND date>=? AND date<=?"
    params: list = [start, end]
    if category and category != "Overall":
        q += " AND COALESCE(NULLIF(category,''),'General')=?"
        params.append(category)
    if account_id is not None:
        q += " AND account_id=?"
        params.append(account_id)
    row = conn.execute(q, params).fetchone()
    return float(row["s"]), int(row["c"])


def _enrich(conn, row, today: date) -> dict:
    b = dict(row)
    start_s, end_s = _row_range(b)
    b["start_date"], b["end_date"] = start_s, end_s
    spent, count = _spent(conn, start_s, end_s, b["category"], b["account_id"])
    limit = float(b["limit_amount"])
    pct = round(spent / limit * 100, 1) if limit else 0.0
    remaining = round(limit - spent, 2)
    status = "over" if pct > 100 else ("warning" if pct >= 75 else "ok")

    ds, de = date.fromisoformat(start_s), date.fromisoformat(end_s)
    total_days = (de - ds).days + 1
    if today < ds:
        elapsed, projected = 0, spent
    elif today > de:
        elapsed, projected = total_days, spent
    else:
        elapsed = (today - ds).days + 1
        projected = spent / elapsed * total_days if elapsed else spent
    days_left = total_days - elapsed

    account_name = None
    if b["account_id"] is not None:
        r = conn.execute("SELECT name FROM accounts WHERE id=?", (b["account_id"],)).fetchone()
        account_name = r["name"] if r else None
    return {
        **b,
        "account_name": account_name,
        "spent": round(spent, 2),
        "remaining": remaining,
        "pct_used": pct,
        "status": status,
        "tx_count": count,
        "projected_spend": round(projected, 2),
        "projected_over": round(projected - limit, 2) if projected > limit else 0.0,
        "days_in_month": total_days,
        "days_total": total_days,
        "days_elapsed": elapsed,
        "days_left": days_left,
        "safe_per_day": round(remaining / days_left, 2) if days_left > 0 and remaining > 0 else 0.0,
    }


def _summary(conn, enriched, start, end, today):
    inc = conn.execute("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE kind='income' AND date>=? AND date<=?", (start, end)).fetchone()["s"]
    exp = conn.execute("SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE kind='expense' AND date>=? AND date<=?", (start, end)).fetchone()["s"]
    ds, de = date.fromisoformat(start), date.fromisoformat(end)
    total_days = (de - ds).days + 1
    elapsed = 0 if today < ds else (total_days if today > de else (today - ds).days + 1)
    overall = next((b for b in enriched if b["category"] == "Overall" and b["account_id"] is None), None)
    cat_budgets = [b for b in enriched if b["category"] != "Overall" and b["account_id"] is None]
    allocated_total = round(sum(b["limit_amount"] for b in cat_budgets), 2)
    overall_limit = overall["limit_amount"] if overall else None
    return {
        "month": start[:7],
        "start_date": start,
        "end_date": end,
        "days_total": total_days,
        "days_in_month": total_days,
        "days_elapsed": elapsed,
        "days_left": total_days - elapsed,
        "income": round(float(inc), 2),
        "expense": round(float(exp), 2),
        "net": round(float(inc) - float(exp), 2),
        "savings_rate": round((float(inc) - float(exp)) / float(inc) * 100, 1) if inc else None,
        "overall_limit": overall_limit,
        "total_limit": overall_limit,
        "overall_spent": overall["spent"] if overall else round(float(exp), 2),
        "allocated_total": allocated_total,
        "unallocated": round(overall_limit - allocated_total, 2) if overall_limit is not None else None,
        "over_allocated": overall_limit is not None and allocated_total > overall_limit,
        "category_budgets_total": allocated_total,
        "allocated_spent_total": round(sum(b["spent"] for b in cat_budgets), 2),
        "category_spent_total": round(sum(b["spent"] for b in cat_budgets), 2),
        "over_count": sum(1 for b in enriched if b["status"] == "over"),
        "warning_count": sum(1 for b in enriched if b["status"] == "warning"),
    }


def _overview(conn, start_s: str, end_s: str, today: date) -> dict:
    rows = conn.execute(
        """SELECT * FROM budgets WHERE start_date=? AND end_date=?
           ORDER BY (category='Overall' AND account_id IS NULL) DESC, category, account_id""",
        (start_s, end_s),
    ).fetchall()
    enriched = [_enrich(conn, r, today) for r in rows]
    summary = _summary(conn, enriched, start_s, end_s, today)

    budgeted_cats = {b["category"] for b in enriched if b["account_id"] is None and b["category"] != "Overall"}
    unbudgeted = []
    for r in conn.execute(
        """SELECT COALESCE(NULLIF(category,''),'General') cat, SUM(amount) spent, COUNT(*) c
             FROM transactions WHERE kind='expense' AND date>=? AND date<=? GROUP BY cat ORDER BY spent DESC""",
        (start_s, end_s),
    ).fetchall():
        if r["cat"] not in budgeted_cats:
            unbudgeted.append({"category": r["cat"], "spent": round(float(r["spent"]), 2), "count": int(r["c"])})
    return {
        "month": start_s[:7],
        "start_date": start_s,
        "end_date": end_s,
        "budgets": enriched,
        "summary": summary,
        "unbudgeted": unbudgeted,
    }


@router.get("")
def budgets(month: Optional[str] = Query(default=None), start: Optional[str] = Query(default=None),
            end: Optional[str] = Query(default=None)):
    start_s, end_s = _resolve_range(month=month, start=start, end=end)
    conn = get_conn()
    try:
        return _overview(conn, start_s, end_s, date.today())
    finally:
        conn.close()


@router.get("/periods")
def periods(limit: int = Query(default=24, le=100)):
    """Saved periods, newest first — lets the UI jump between budgets."""
    conn = get_conn()
    try:
        rows = conn.execute(
            """SELECT b.start_date, b.end_date,
                      MAX(CASE WHEN b.category='Overall' AND b.account_id IS NULL THEN b.limit_amount END) AS total_limit,
                      COUNT(*) AS rows_count,
                      (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t
                        WHERE t.kind='expense' AND t.date >= b.start_date AND t.date <= b.end_date) AS spent
                 FROM budgets b
                WHERE b.start_date IS NOT NULL AND b.end_date IS NOT NULL
                GROUP BY b.start_date, b.end_date
                ORDER BY b.end_date DESC
                LIMIT ?""",
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def _sim_plan_dict(row) -> dict:
    try:
        raw = json.loads(row["allocations"] or "[]")
    except (TypeError, ValueError):
        raw = []
    allocations = [
        {"category": str(a.get("category")), "amount": round(float(a.get("amount", 0)), 2)}
        for a in raw
        if isinstance(a, dict) and str(a.get("category") or "").strip()
    ] if isinstance(raw, list) else []
    return {
        "id": row["id"], "name": row["name"], "total": round(float(row["total"]), 2),
        "allocations": allocations, "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def _clean_sim_allocations(allocations) -> list[dict]:
    cleaned, seen = [], set()
    for a in allocations:
        cat = a.category.strip()
        if not cat:
            raise HTTPException(422, "Every simulator slice needs a category name")
        if cat.lower() in ("overall", "saving"):
            raise HTTPException(422, f"“{cat}” is reserved — it can’t be a simulator category")
        if cat.lower() in seen:
            raise HTTPException(422, f"“{cat}” appears more than once in the plan")
        seen.add(cat.lower())
        cleaned.append({"category": cat, "amount": round(float(a.amount), 2)})
    if not any(a["amount"] > 0 for a in cleaned):
        raise HTTPException(422, "Allocate at least one category before saving the plan")
    return cleaned


def _sim_name_taken(conn, name: str, exclude_id=None) -> bool:
    q = "SELECT id FROM budget_sim_plans WHERE name=? COLLATE NOCASE"
    params: list = [name]
    if exclude_id is not None:
        q += " AND id!=?"
        params.append(exclude_id)
    return conn.execute(q, params).fetchone() is not None


@router.get("/sim-plans")
def sim_plans():
    """Saved simulator-only plans — never real budgets, periods or spending."""
    conn = get_conn()
    try:
        rows = conn.execute("SELECT * FROM budget_sim_plans ORDER BY updated_at DESC, id DESC").fetchall()
        return [_sim_plan_dict(r) for r in rows]
    finally:
        conn.close()


@router.post("/sim-plans", status_code=201)
def create_sim_plan(payload: SimPlanCreate):
    name = payload.name.strip()
    if not name:
        raise HTTPException(422, "Give the plan a name")
    allocations = _clean_sim_allocations(payload.allocations)
    conn = get_conn()
    try:
        if _sim_name_taken(conn, name):
            raise HTTPException(409, f"A simulator plan named “{name}” already exists — overwrite it or pick another name")
        now = now_iso()
        cur = conn.execute(
            "INSERT INTO budget_sim_plans (name, total, allocations, created_at, updated_at) VALUES (?,?,?,?,?)",
            (name, round(payload.total, 2), json.dumps(allocations), now, now),
        )
        conn.commit()
        return _sim_plan_dict(conn.execute("SELECT * FROM budget_sim_plans WHERE id=?", (cur.lastrowid,)).fetchone())
    finally:
        conn.close()


@router.put("/sim-plans/{plan_id}")
def update_sim_plan(plan_id: int, payload: SimPlanUpdate):
    name = payload.name.strip()
    if not name:
        raise HTTPException(422, "Give the plan a name")
    allocations = _clean_sim_allocations(payload.allocations)
    conn = get_conn()
    try:
        if not conn.execute("SELECT id FROM budget_sim_plans WHERE id=?", (plan_id,)).fetchone():
            raise HTTPException(404, "Simulator plan not found")
        if _sim_name_taken(conn, name, exclude_id=plan_id):
            raise HTTPException(409, f"A simulator plan named “{name}” already exists")
        conn.execute(
            "UPDATE budget_sim_plans SET name=?, total=?, allocations=?, updated_at=? WHERE id=?",
            (name, round(payload.total, 2), json.dumps(allocations), now_iso(), plan_id),
        )
        conn.commit()
        return _sim_plan_dict(conn.execute("SELECT * FROM budget_sim_plans WHERE id=?", (plan_id,)).fetchone())
    finally:
        conn.close()


@router.delete("/sim-plans/{plan_id}")
def delete_sim_plan(plan_id: int):
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM budget_sim_plans WHERE id=?", (plan_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(404, "Simulator plan not found")
        return {"ok": True}
    finally:
        conn.close()


@router.put("/period")
def upsert_period(payload: BudgetPeriodUpsert):
    """Atomically replace the total + category split for one period.

    One request means an edit can never be left half-saved.
    """
    start_s, end_s = _resolve_range(start=payload.start_date, end=payload.end_date)
    wanted: dict[str, tuple[str, float]] = {}
    for a in payload.allocations:
        cat = a.category.strip() or "General"
        if cat.lower() == "overall":
            raise HTTPException(422, "Use the total limit for an overall cap, not a category slice")
        key = cat.lower()
        if key in wanted:
            raise HTTPException(409, f"“{cat}” appears more than once in the split")
        wanted[key] = (cat, round(a.limit_amount, 2))

    conn = get_conn()
    try:
        now = now_iso()
        existing = [dict(r) for r in conn.execute(
            "SELECT * FROM budgets WHERE start_date=? AND end_date=? AND account_id IS NULL", (start_s, end_s)
        ).fetchall()]
        overall = next((r for r in existing if r["category"] == "Overall"), None)

        if payload.total_limit is None:
            if overall:
                conn.execute("DELETE FROM budgets WHERE id=?", (overall["id"],))
        elif overall:
            conn.execute("UPDATE budgets SET limit_amount=?, note=?, updated_at=? WHERE id=?",
                         (payload.total_limit, payload.note.strip(), now, overall["id"]))
        else:
            conn.execute(
                """INSERT INTO budgets (month, start_date, end_date, category, account_id, limit_amount, note, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?)""",
                (start_s[:7], start_s, end_s, "Overall", None, payload.total_limit, payload.note.strip(), now, now),
            )

        by_cat = {r["category"].lower(): r for r in existing if r["category"] != "Overall"}
        for key, (cat, amount) in wanted.items():
            row = by_cat.get(key)
            if row:
                conn.execute("UPDATE budgets SET category=?, limit_amount=?, updated_at=? WHERE id=?",
                             (cat, amount, now, row["id"]))
            else:
                conn.execute(
                    """INSERT INTO budgets (month, start_date, end_date, category, account_id, limit_amount, note, created_at, updated_at)
                       VALUES (?,?,?,?,?,?,?,?,?)""",
                    (start_s[:7], start_s, end_s, cat, None, amount, "", now, now),
                )
        for key, row in by_cat.items():
            if key not in wanted:
                conn.execute("DELETE FROM budgets WHERE id=?", (row["id"],))
        conn.commit()
        return _overview(conn, start_s, end_s, date.today())
    finally:
        conn.close()


@router.delete("/period")
def delete_period(start: str, end: str):
    start_s, end_s = _resolve_range(start=start, end=end)
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM budgets WHERE start_date=? AND end_date=?", (start_s, end_s))
        conn.commit()
        return {"ok": True, "deleted": cur.rowcount}
    finally:
        conn.close()


@router.post("", status_code=201)
def create_budget(payload: BudgetCreate):
    category = (payload.category.strip() or "Overall")
    start_s, end_s = _resolve_range(month=payload.month, start=payload.start_date, end=payload.end_date)
    conn = get_conn()
    try:
        if payload.account_id is not None and not conn.execute("SELECT id FROM accounts WHERE id=?", (payload.account_id,)).fetchone():
            raise HTTPException(404, "Account not found")
        if _dup_exists(conn, start_s, end_s, category, payload.account_id):
            raise HTTPException(409, "A budget for this period/category/account already exists")
        now = now_iso()
        cur = conn.execute(
            """INSERT INTO budgets (month, start_date, end_date, category, account_id, limit_amount, note, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?)""",
            (start_s[:7], start_s, end_s, category, payload.account_id, payload.limit_amount, payload.note.strip(), now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM budgets WHERE id=?", (cur.lastrowid,)).fetchone()
        return _enrich(conn, row, date.today())
    finally:
        conn.close()


@router.post("/copy-previous")
def copy_previous(month: Optional[str] = Query(default=None), start: Optional[str] = Query(default=None),
                  end: Optional[str] = Query(default=None)):
    """Copy budgets from the most recent period ending before the target period."""
    target_start, target_end = _resolve_range(month=month, start=start, end=end)
    conn = get_conn()
    try:
        src = conn.execute(
            """SELECT start_date, end_date FROM budgets
               WHERE end_date < ? ORDER BY end_date DESC, start_date DESC LIMIT 1""",
            (target_start,),
        ).fetchone()
        if not src:
            return {"ok": True, "copied": 0, "from_month": None, "from_start": None, "from_end": None}
        rows = [dict(r) for r in conn.execute(
            "SELECT * FROM budgets WHERE start_date=? AND end_date=?", (src["start_date"], src["end_date"])
        ).fetchall()]
        now = now_iso()
        copied = 0
        for r in rows:
            if not _dup_exists(conn, target_start, target_end, r["category"], r["account_id"]):
                conn.execute(
                    """INSERT INTO budgets (month, start_date, end_date, category, account_id, limit_amount, note, created_at, updated_at)
                       VALUES (?,?,?,?,?,?,?,?,?)""",
                    (target_start[:7], target_start, target_end, r["category"], r["account_id"],
                     r["limit_amount"], r["note"], now, now),
                )
                copied += 1
        conn.commit()
        return {"ok": True, "copied": copied, "from_month": src["start_date"][:7],
                "from_start": src["start_date"], "from_end": src["end_date"]}
    finally:
        conn.close()


@router.patch("/{budget_id}")
def update_budget(budget_id: int, payload: BudgetUpdate):
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM budgets WHERE id=?", (budget_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Budget not found")
        existing = dict(row)
        cur_start, cur_end = _row_range(existing)
        if payload.start_date is not None or payload.end_date is not None:
            start_s, end_s = _resolve_range(
                start=payload.start_date or date.fromisoformat(cur_start),
                end=payload.end_date or date.fromisoformat(cur_end),
            )
        elif payload.month is not None:
            start_s, end_s = _month_bounds(payload.month)
        else:
            start_s, end_s = cur_start, cur_end
        category = (payload.category.strip() or "Overall") if payload.category is not None else existing["category"]
        account_id = payload.account_id if payload.account_id is not None else existing["account_id"]
        if _dup_exists(conn, start_s, end_s, category, account_id, exclude_id=budget_id):
            raise HTTPException(409, "A budget for this period/category/account already exists")
        conn.execute(
            """UPDATE budgets SET month=?, start_date=?, end_date=?, category=?, account_id=?,
               limit_amount=?, note=?, updated_at=? WHERE id=?""",
            (
                start_s[:7], start_s, end_s, category, account_id,
                payload.limit_amount if payload.limit_amount is not None else existing["limit_amount"],
                payload.note.strip() if payload.note is not None else existing["note"],
                now_iso(), budget_id,
            ),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM budgets WHERE id=?", (budget_id,)).fetchone()
        return _enrich(conn, updated, date.today())
    finally:
        conn.close()


@router.delete("/{budget_id}")
def delete_budget(budget_id: int):
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM budgets WHERE id=?", (budget_id,))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(404, "Budget not found")
        return {"ok": True}
    finally:
        conn.close()
