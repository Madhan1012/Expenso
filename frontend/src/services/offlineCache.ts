import { useEffect, useSyncExternalStore } from "react";
import type { Account, BudgetOverview, Overview, Report, Tx } from "../api/client";

/**
 * Persistent client-side offline cache & connectivity state for Expenso.
 *
 * Uses IndexedDB (`expenso_offline_cache`) with an in-memory read-through map
 * and a safe `localStorage` fallback so every page loads instantly when
 * disconnected from Tailscale or the network. Calls `navigator.storage.persist()`
 * at boot to protect cached data and Service Worker assets from browser eviction.
 */

const DB_NAME = "expenso_offline_cache";
const DB_VERSION = 1;
const STORE_RESPONSES = "responses";
const STORE_META = "meta";
const LAST_SYNC_LS_KEY = "expenso-offline-last-sync-v1";
const FALLBACK_LS_PREFIX = "expenso-cache-v1:";

export interface CachedRecord<T = unknown> {
  key: string;
  data: T;
  updatedAt: string;
}

export interface OfflineStatus {
  offline: boolean;
  reconnecting: boolean;
  lastSyncedAt: string | null;
  persisted: boolean;
  cachedCount: number;
}

function readLastSyncFromLocalStorage(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(LAST_SYNC_LS_KEY);
  } catch {
    return null;
  }
}

let status: OfflineStatus = {
  offline: false,
  reconnecting: false,
  lastSyncedAt: readLastSyncFromLocalStorage(),
  persisted: false,
  cachedCount: 0,
};

const statusListeners = new Set<() => void>();
const reconnectListeners = new Set<() => void>();
const memCache = new Map<string, CachedRecord>();

function emitStatus() {
  for (const listener of statusListeners) listener();
}

function updateStatus(patch: Partial<OfflineStatus>) {
  let changed = false;
  for (const [k, v] of Object.entries(patch) as Array<[keyof OfflineStatus, OfflineStatus[keyof OfflineStatus]]>) {
    if (status[k] !== v) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  status = { ...status, ...patch };
  emitStatus();
}

export function getOfflineStatus(): OfflineStatus {
  return status;
}

export function subscribeOfflineStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function useOfflineStatus(): OfflineStatus {
  return useSyncExternalStore(subscribeOfflineStatus, getOfflineStatus, getOfflineStatus);
}

export function setOfflineState(offline: boolean): void {
  updateStatus({ offline });
}

export function setReconnectingState(reconnecting: boolean): void {
  updateStatus({ reconnecting });
}

export function onReconnected(listener: () => void): () => void {
  reconnectListeners.add(listener);
  return () => {
    reconnectListeners.delete(listener);
  };
}

export function notifyReconnected(): void {
  for (const listener of reconnectListeners) {
    try {
      listener();
    } catch {
      // ignore subscriber errors
    }
  }
}

/** Re-runs a page's loader automatically whenever Tailscale/network reconnects. */
export function useOnReconnected(callback: () => void): void {
  useEffect(() => onReconnected(callback), [callback]);
}

/**
 * Identifies Tailscale-OFF / DNS / timeout / gateway errors cleanly even when
 * iOS Safari / desktop browsers report `navigator.onLine === true` over Wi-Fi/5G.
 */
export function isOfflineNetworkError(err: unknown): boolean {
  if (!err) return false;
  if (typeof DOMException !== "undefined" && err instanceof DOMException && err.name === "AbortError") {
    return true;
  }
  if (err instanceof Error && err.name === "AbortError") return true;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /abort|timeout|load failed|failed to fetch|networkerror|network request failed|request failed \(50[234]\)/i.test(
    msg,
  );
}

/** Requests durable browser storage so iOS Safari / Chrome avoid evicting cached data. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage) return false;
    if (navigator.storage.persisted) {
      const already = await navigator.storage.persisted();
      if (already) {
        updateStatus({ persisted: true });
        return true;
      }
    }
    if (navigator.storage.persist) {
      const granted = await navigator.storage.persist();
      updateStatus({ persisted: granted });
      return granted;
    }
  } catch {
    // ignore unsupported environments
  }
  return false;
}

/* ---------- IndexedDB storage layer with localStorage fallback ---------- */

let dbPromise: Promise<IDBDatabase> | null = null;

function openCacheDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_RESPONSES)) {
        db.createObjectStore(STORE_RESPONSES, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "key" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("Failed to open Expenso offline cache DB"));
    };
  });
  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function writeFallbackLocalStorage(key: string, record: CachedRecord): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(`${FALLBACK_LS_PREFIX}${key}`, JSON.stringify(record));
  } catch {
    // ignore quota / private mode errors
  }
}

function readFallbackLocalStorage<T>(key: string): CachedRecord<T> | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(`${FALLBACK_LS_PREFIX}${key}`);
    if (!raw) return null;
    return JSON.parse(raw) as CachedRecord<T>;
  } catch {
    return null;
  }
}

function saveLastSyncLocalStorage(iso: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(LAST_SYNC_LS_KEY, iso);
  } catch {
    // ignore
  }
}

/** Loads persisted sync metadata and warms the in-memory cache from IndexedDB on boot. */
export async function hydrateOfflineCacheMeta(): Promise<void> {
  try {
    const db = await openCacheDb();
    const tx = db.transaction([STORE_RESPONSES, STORE_META], "readonly");
    const [all, metaSync] = await Promise.all([
      idbReq<CachedRecord[]>(tx.objectStore(STORE_RESPONSES).getAll()),
      idbReq<{ key: string; value: string } | undefined>(
        tx.objectStore(STORE_META).get("lastSyncedAt"),
      ),
    ]);
    for (const rec of all) {
      if (rec && typeof rec.key === "string") {
        memCache.set(rec.key, rec);
      }
    }
    const lastSyncedAt = metaSync?.value ?? status.lastSyncedAt;
    if (lastSyncedAt) saveLastSyncLocalStorage(lastSyncedAt);
    updateStatus({
      lastSyncedAt,
      cachedCount: memCache.size,
    });
  } catch {
    // IndexedDB unavailable; localStorage fallback stays active
  }
}

export async function writeCachedResponse(key: string, data: unknown): Promise<void> {
  const updatedAt = new Date().toISOString();
  const record: CachedRecord = { key, data, updatedAt };
  memCache.set(key, record);
  saveLastSyncLocalStorage(updatedAt);
  updateStatus({ lastSyncedAt: updatedAt, cachedCount: memCache.size });

  try {
    const db = await openCacheDb();
    const tx = db.transaction([STORE_RESPONSES, STORE_META], "readwrite");
    tx.objectStore(STORE_RESPONSES).put(record);
    tx.objectStore(STORE_META).put({ key: "lastSyncedAt", value: updatedAt });
    await txDone(tx);
  } catch {
    writeFallbackLocalStorage(key, record);
  }
}

export async function readCachedResponse<T>(key: string): Promise<T | null> {
  const inMem = memCache.get(key);
  if (inMem) return inMem.data as T;

  try {
    const db = await openCacheDb();
    const tx = db.transaction([STORE_RESPONSES], "readonly");
    const rec = await idbReq<CachedRecord<T> | undefined>(
      tx.objectStore(STORE_RESPONSES).get(key),
    );
    if (rec) {
      memCache.set(key, rec);
      return rec.data;
    }
    return null;
  } catch {
    const fallback = readFallbackLocalStorage<T>(key);
    if (fallback) {
      memCache.set(key, fallback);
      return fallback.data;
    }
    return null;
  }
}

async function listAllCachedResponses(): Promise<CachedRecord[]> {
  try {
    const db = await openCacheDb();
    const tx = db.transaction([STORE_RESPONSES], "readonly");
    const all = await idbReq<CachedRecord[]>(tx.objectStore(STORE_RESPONSES).getAll());
    for (const rec of all) {
      if (rec && typeof rec.key === "string") memCache.set(rec.key, rec);
    }
    return all;
  } catch {
    return [...memCache.values()];
  }
}

/* ---------- Pure offline derivation helpers (match backend SQL semantics) ---------- */

function countsTowardTotal(account: Account): boolean {
  if (account.name === "Bank Minimum Balance") return false;
  const t = (account.type || "").trim().toLowerCase();
  return t !== "unuseable" && t !== "unusable";
}

function normalizeCategory(cat?: string): string {
  const trimmed = (cat ?? "").trim();
  return trimmed || "General";
}

export function deriveTransactionsFromLedger(allTxs: Tx[], params: URLSearchParams): Tx[] {
  const accountIdParam = params.get("account_id");
  const accountId =
    accountIdParam && accountIdParam !== "all" ? Number(accountIdParam) : null;
  const kind = params.get("kind");
  const category = params.get("category");
  const search = params.get("search")?.trim().toLowerCase() || "";
  const start = params.get("start") || "";
  const end = params.get("end") || "";
  const sort = params.get("sort") || "date";
  const order = (params.get("order") || "desc").toLowerCase();
  const limit = Math.min(Number(params.get("limit")) || 500, 2000);

  const filtered = allTxs.filter((t) => {
    if (accountId !== null && Number.isFinite(accountId) && t.account_id !== accountId) {
      return false;
    }
    if ((kind === "income" || kind === "expense") && t.kind !== kind) return false;
    if (category && normalizeCategory(t.category) !== category) return false;
    if (search && !t.name.toLowerCase().includes(search)) return false;
    if (start && t.date < start) return false;
    if (end && t.date > end) return false;
    return true;
  });

  const dir = order === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    let cmp = 0;
    if (sort === "amount") {
      cmp = a.amount - b.amount;
    } else if (sort === "created_at") {
      cmp = (a.created_at || "").localeCompare(b.created_at || "");
    } else {
      cmp = a.date.localeCompare(b.date);
    }
    if (cmp !== 0) return cmp * dir;
    return (a.id - b.id) * dir;
  });

  return filtered.slice(0, limit);
}

export function deriveStatementsFromLedger(allTxs: Tx[], params: URLSearchParams): Tx[] {
  const accountIdParam = params.get("account_id");
  const accountId =
    accountIdParam && accountIdParam !== "all" ? Number(accountIdParam) : null;
  const start = params.get("start") || "";
  const end = params.get("end") || "";
  const limit = Math.min(Number(params.get("limit")) || 1000, 5000);

  const filtered = allTxs.filter((t) => {
    if (accountId !== null && Number.isFinite(accountId) && t.account_id !== accountId) {
      return false;
    }
    if (start && t.date < start) return false;
    if (end && t.date > end) return false;
    return true;
  });

  filtered.sort((a, b) => {
    const cmp = b.date.localeCompare(a.date);
    return cmp !== 0 ? cmp : b.id - a.id;
  });

  return filtered.slice(0, limit);
}

export function deriveReportFromLedger(
  accounts: Account[],
  allTxs: Tx[],
  params: URLSearchParams,
): Report {
  const accountIdParam = params.get("account_id");
  const useAccount = Boolean(accountIdParam && accountIdParam !== "all");
  const accountId = useAccount ? Number(accountIdParam) : null;
  const start = params.get("start") || "";
  const end = params.get("end") || "";

  const inRange = allTxs.filter((t) => {
    if (useAccount && accountId !== null && t.account_id !== accountId) return false;
    if (start && t.date < start) return false;
    if (end && t.date > end) return false;
    return true;
  });

  let totalIncome = 0;
  let totalExpense = 0;
  const dailyMap = new Map<string, { income: number; expense: number }>();
  const catMap = new Map<string, { expense: number; count: number }>();
  const acctMap = new Map<number, { income: number; expense: number; count: number }>();

  for (const t of inRange) {
    if (t.kind === "income") totalIncome += t.amount;
    else totalExpense += t.amount;

    const dEntry = dailyMap.get(t.date) ?? { income: 0, expense: 0 };
    if (t.kind === "income") dEntry.income += t.amount;
    else dEntry.expense += t.amount;
    dailyMap.set(t.date, dEntry);

    if (t.kind === "expense") {
      const cat = normalizeCategory(t.category);
      const cEntry = catMap.get(cat) ?? { expense: 0, count: 0 };
      cEntry.expense += t.amount;
      cEntry.count += 1;
      catMap.set(cat, cEntry);
    }

    const aEntry = acctMap.get(t.account_id) ?? { income: 0, expense: 0, count: 0 };
    if (t.kind === "income") aEntry.income += t.amount;
    else aEntry.expense += t.amount;
    aEntry.count += 1;
    acctMap.set(t.account_id, aEntry);
  }

  let cum = 0;
  const daily = [...dailyMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, row]) => {
      const dailyNet = row.income - row.expense;
      cum += dailyNet;
      return {
        date,
        income: row.income,
        expense: row.expense,
        net: cum,
        daily_net: dailyNet,
      };
    });

  const sortedAccounts = [...accounts].sort((a, b) => a.id - b.id);
  const relevantAccounts = useAccount
    ? sortedAccounts.filter((a) => a.id === accountId)
    : sortedAccounts;

  const byAccount = relevantAccounts.map((a) => {
    const agg = acctMap.get(a.id) ?? { income: 0, expense: 0, count: 0 };
    return {
      id: a.id,
      name: a.name,
      income: agg.income,
      expense: agg.expense,
      count: agg.count,
    };
  });

  const byCategory = [...catMap.entries()]
    .map(([category, agg]) => ({ category, expense: agg.expense, count: agg.count }))
    .sort((a, b) => b.expense - a.expense);

  const totalBalance = useAccount
    ? (accounts.find((a) => a.id === accountId)?.current_balance ?? 0)
    : accounts.filter(countsTowardTotal).reduce((s, a) => s + a.current_balance, 0);

  return {
    total_income: totalIncome,
    total_expense: totalExpense,
    net: totalIncome - totalExpense,
    total_balance: totalBalance,
    daily,
    by_account: byAccount,
    by_category: byCategory,
  };
}

export function deriveOverviewFromCache(
  accounts: Account[],
  allTxs: Tx[],
  deadlines: Array<{ done: number; due_date: string }> | null,
  recurring: Array<{ active: number }> | null,
  todayIso: string,
): Overview {
  const totalBalance = accounts
    .filter(countsTowardTotal)
    .reduce((s, a) => s + a.current_balance, 0);
  let totalIncome = 0;
  let totalExpense = 0;
  for (const t of allTxs) {
    if (t.kind === "income") totalIncome += t.amount;
    else totalExpense += t.amount;
  }
  const overdueDeadlines = (deadlines ?? []).filter(
    (d) => !d.done && d.due_date < todayIso,
  ).length;
  const activeRecurring = (recurring ?? []).filter((r) => Boolean(r.active)).length;

  return {
    total_balance: totalBalance,
    accounts,
    total_income: totalIncome,
    total_expense: totalExpense,
    net: totalIncome - totalExpense,
    overdue_deadlines: overdueDeadlines,
    active_recurring: activeRecurring,
  };
}

/**
 * Resolves a cached GET response for `path`.
 *
 * 1. Exact key hit in IndexedDB / memory cache.
 * 2. Local offline derivation from the persisted full ledger (`/accounts` +
 *    `/transactions?limit=2000`) so Dashboard, Reports, Statements, and Expenses
 *    keep working offline even on a new calendar day or custom date range.
 */
export async function getOfflineResponse<T>(path: string): Promise<T | null> {
  const exact = await readCachedResponse<T>(path);
  if (exact !== null) return exact;

  const qIdx = path.indexOf("?");
  const pathname = qIdx >= 0 ? path.slice(0, qIdx) : path;
  const params = new URLSearchParams(qIdx >= 0 ? path.slice(qIdx + 1) : "");

  if (pathname === "/transactions") {
    const fullLedger = await readCachedResponse<Tx[]>("/transactions?limit=2000");
    if (fullLedger) {
      return deriveTransactionsFromLedger(fullLedger, params) as unknown as T;
    }
    if (params.get("kind") === "expense") {
      const expenseLedger = await readCachedResponse<Tx[]>(
        "/transactions?kind=expense&limit=2000",
      );
      if (expenseLedger) {
        return deriveTransactionsFromLedger(expenseLedger, params) as unknown as T;
      }
    }
    return null;
  }

  if (pathname === "/statements") {
    const fullLedger = await readCachedResponse<Tx[]>("/transactions?limit=2000");
    if (fullLedger) {
      return deriveStatementsFromLedger(fullLedger, params) as unknown as T;
    }
    return null;
  }

  if (pathname === "/reports/summary") {
    const [accounts, fullLedger] = await Promise.all([
      readCachedResponse<Account[]>("/accounts"),
      readCachedResponse<Tx[]>("/transactions?limit=2000"),
    ]);
    if (accounts && fullLedger) {
      return deriveReportFromLedger(accounts, fullLedger, params) as unknown as T;
    }
    return null;
  }

  if (pathname === "/overview") {
    const [accounts, fullLedger, deadlines, recurring] = await Promise.all([
      readCachedResponse<Account[]>("/accounts"),
      readCachedResponse<Tx[]>("/transactions?limit=2000"),
      readCachedResponse<Array<{ done: number; due_date: string }>>("/deadlines"),
      readCachedResponse<Array<{ active: number }>>("/recurring"),
    ]);
    if (accounts && fullLedger) {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      return deriveOverviewFromCache(
        accounts,
        fullLedger,
        deadlines,
        recurring,
        todayIso,
      ) as unknown as T;
    }
    return null;
  }

  if (pathname === "/budgets") {
    // If an exact start/end range wasn't cached, check if we have a cached budget
    // overview for the same month prefix (e.g., YYYY-MM).
    const monthParam = params.get("month") || params.get("start")?.slice(0, 7) || "";
    if (monthParam) {
      const all = await listAllCachedResponses();
      const match = all.find((rec) => {
        if (!rec.key.startsWith("/budgets?")) return false;
        const data = rec.data as Partial<BudgetOverview> | null;
        return Boolean(
          data &&
            (data.month === monthParam || data.start_date?.startsWith(monthParam)),
        );
      });
      if (match) return match.data as T;
    }
    return null;
  }

  return null;
}

/** Formats a relative timestamp like "just now", "4m ago", "2h ago", or a date. */
export function formatSyncAge(iso: string | null): string {
  if (!iso) return "never synced";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "cached locally";
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 45) return "just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}
