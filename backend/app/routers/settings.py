from fastapi import APIRouter, HTTPException
from ..database import get_conn, now_iso
from ..schemas import SettingUpdate

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("")
def list_settings():
    """All DB-backed app settings as a {key: value} map (single-user app)."""
    conn = get_conn()
    try:
        rows = conn.execute("SELECT key, value FROM settings ORDER BY key").fetchall()
        return {r["key"]: r["value"] for r in rows}
    finally:
        conn.close()


@router.put("/{key}")
def set_setting(key: str, payload: SettingUpdate):
    key = key.strip()
    if not key:
        raise HTTPException(422, "Setting key is required")
    conn = get_conn()
    try:
        conn.execute(
            """INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at""",
            (key, payload.value, now_iso()),
        )
        conn.commit()
        return {"key": key, "value": payload.value}
    finally:
        conn.close()


@router.delete("/{key}")
def delete_setting(key: str):
    conn = get_conn()
    try:
        cur = conn.execute("DELETE FROM settings WHERE key=?", (key.strip(),))
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(404, "Setting not found")
        return {"ok": True}
    finally:
        conn.close()
