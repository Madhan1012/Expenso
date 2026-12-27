import sqlite3
import os
from pathlib import Path
from datetime import datetime, timezone

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DB_PATH = os.environ.get("FINANCE_DB", str(DATA_DIR / "finance.db"))


def _connect() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    opening_balance REAL NOT NULL DEFAULT 0,
    current_balance REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK(kind IN ('income','expense')),
    name TEXT NOT NULL,
    amount REAL NOT NULL CHECK(amount > 0),
    date TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'General',
    recurring_id INTEGER NULL REFERENCES recurring(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tx_account_date ON transactions(account_id, date);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE TABLE IF NOT EXISTS recurring (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    amount REAL NOT NULL CHECK(amount > 0),
    kind TEXT NOT NULL DEFAULT 'expense' CHECK(kind IN ('income','expense')),
    category TEXT NOT NULL DEFAULT 'General',
    start_date TEXT NOT NULL,
    recurrence TEXT NOT NULL CHECK(recurrence IN ('daily_1','daily_2','daily_3','daily_4','daily_5','daily_6','weekly','monthly','yearly')),
    last_generated TEXT NULL,
    next_due TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deadlines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    amount REAL NOT NULL DEFAULT 0 CHECK(amount >= 0),
    due_date TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deadlines_due ON deadlines(due_date);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    month TEXT NOT NULL,
    start_date TEXT NULL,
    end_date TEXT NULL,
    category TEXT NOT NULL DEFAULT 'Overall',
    account_id INTEGER NULL REFERENCES accounts(id) ON DELETE SET NULL,
    limit_amount REAL NOT NULL CHECK(limit_amount > 0),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_budgets_month ON budgets(month);
CREATE TABLE IF NOT EXISTS budget_sim_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    total REAL NOT NULL CHECK(total > 0),
    allocations TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS investments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'Other',
    invested REAL NOT NULL DEFAULT 0 CHECK(invested >= 0),
    current_value REAL NOT NULL DEFAULT 0 CHECK(current_value >= 0),
    monthly_contribution REAL NOT NULL DEFAULT 0 CHECK(monthly_contribution >= 0),
    expected_return REAL NOT NULL DEFAULT 0,
    start_date TEXT NULL,
    notes TEXT NOT NULL DEFAULT '',
    source_tx_ids TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_investments_type ON investments(type);

CREATE TABLE IF NOT EXISTS loans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person TEXT NOT NULL,
    principal REAL NOT NULL CHECK(principal > 0),
    start_date TEXT NOT NULL,
    due_date TEXT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_loans_person ON loans(person);

CREATE TABLE IF NOT EXISTS loan_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    amount REAL NOT NULL CHECK(amount > 0),
    date TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_loan_payments_loan ON loan_payments(loan_id, date);
"""


def _migrate(conn: sqlite3.Connection) -> None:
    """Add columns that post-date the original schema (existing DBs)."""
    additions = [
        ("transactions", "category", "TEXT NOT NULL DEFAULT 'General'"),
        ("recurring", "category", "TEXT NOT NULL DEFAULT 'General'"),
        ("budgets", "start_date", "TEXT NULL"),
        ("budgets", "end_date", "TEXT NULL"),
        ("investments", "source_tx_ids", "TEXT NOT NULL DEFAULT ''"),
    ]
    for table, column, ddl in additions:
        cols = {row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if cols and column not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
    # Period index must be created after the columns exist on upgraded DBs.
    conn.execute("CREATE INDEX IF NOT EXISTS idx_budgets_period ON budgets(start_date, end_date)")
    # Backfill budget periods from their legacy calendar month.
    import calendar as _cal
    for r in conn.execute("SELECT id, month FROM budgets WHERE start_date IS NULL OR end_date IS NULL").fetchall():
        try:
            y, m = int(r["month"][:4]), int(r["month"][5:7])
            last = _cal.monthrange(y, m)[1]
            conn.execute("UPDATE budgets SET start_date=?, end_date=? WHERE id=?",
                         (f"{r['month']}-01", f"{r['month']}-{last:02d}", r["id"]))
        except Exception:
            pass


def init_db() -> None:
    conn = _connect()
    try:
        conn.executescript(SCHEMA)
        _migrate(conn)
        conn.commit()
    finally:
        conn.close()


def get_conn() -> sqlite3.Connection:
    return _connect()
