import {
  getOfflineResponse,
  getOfflineStatus,
  isOfflineNetworkError,
  notifyReconnected,
  setOfflineState,
  setReconnectingState,
  writeCachedResponse,
} from "../services/offlineCache";

const BASE = import.meta.env.VITE_API_BASE || "/api";
const GET_TIMEOUT_MS = 2500;
const HEALTH_TIMEOUT_MS = 2000;
const MUTATION_TIMEOUT_MS = 8000;
const OFFLINE_MUTATION_TIMEOUT_MS = 2000;
const WARMUP_COOLDOWN_MS = 30_000;

let warmupInFlight: Promise<void> | null = null;
let lastWarmupAt = 0;
let warmupTimer: ReturnType<typeof setTimeout> | null = null;

interface ReqOptions {
  timeoutMs?: number;
  forceNetwork?: boolean;
  skipCache?: boolean;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let signal = init?.signal;

  if (timeoutMs > 0 && !signal) {
    controller = new AbortController();
    signal = controller.signal;
    timer = setTimeout(() => controller?.abort(), timeoutMs);
  }

  try {
    return await fetch(url, { ...init, headers, signal });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function parseErrorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { detail?: unknown };
  let msg = `Request failed (${res.status})`;
  if (typeof body.detail === "string") msg = body.detail;
  else if (Array.isArray(body.detail)) {
    // FastAPI validation errors: [{loc, msg}, ...]
    msg = body.detail
      .map((d) => ((d as { msg?: string }).msg ?? "Invalid input"))
      .join("; ");
  }
  return msg;
}

function scheduleSnapshotWarmup(delayMs = 500): void {
  if (warmupTimer !== null) clearTimeout(warmupTimer);
  warmupTimer = setTimeout(() => {
    warmupTimer = null;
    void warmOfflineSnapshot({ force: true });
  }, delayMs);
}

async function req<T>(path: string, init?: RequestInit, opts?: ReqOptions): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const isGet = method === "GET";
  const isHealth = path === "/health";
  const currentlyOffline = getOfflineStatus().offline;

  // When already known offline, serve cached/derived GET data immediately (<5ms)
  // so navigating between tabs never stalls waiting for .ts.net DNS timeouts.
  if (isGet && !isHealth && !opts?.skipCache && !opts?.forceNetwork && currentlyOffline) {
    const cached = await getOfflineResponse<T>(path);
    if (cached !== null) return cached;
  }

  const timeoutMs =
    opts?.timeoutMs ??
    (isHealth
      ? HEALTH_TIMEOUT_MS
      : isGet
        ? GET_TIMEOUT_MS
        : currentlyOffline
          ? OFFLINE_MUTATION_TIMEOUT_MS
          : MUTATION_TIMEOUT_MS);

  try {
    const res = await fetchWithTimeout(`${BASE}${path}`, init, timeoutMs);

    if (!res.ok) {
      // 502/503/504 mean proxy/Tailscale upstream is unreachable — treat as offline.
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        throw new Error(`Request failed (${res.status})`);
      }
      // Any 4xx or 500 proves the backend is reachable.
      setOfflineState(false);
      throw new Error(await parseErrorMessage(res));
    }

    const data = (await res.json()) as T;
    if (currentlyOffline) {
      setOfflineState(false);
    }

    if (isGet && !isHealth && !opts?.skipCache) {
      void writeCachedResponse(path, data);
    } else if (!isGet) {
      scheduleSnapshotWarmup(400);
    }

    return data;
  } catch (err) {
    if (!isOfflineNetworkError(err)) {
      throw err;
    }

    setOfflineState(true);

    if (isGet && !isHealth && !opts?.skipCache) {
      const cached = await getOfflineResponse<T>(path);
      if (cached !== null) return cached;
      throw new Error("Server offline — reconnect Tailscale or network to load this view.");
    }

    if (!isGet) {
      throw new Error("You’re offline — reconnect Tailscale or network to save changes.");
    }

    throw err;
  }
}

/**
 * Pre-warms IndexedDB in the background with all core pages' datasets whenever
 * the app is online so every route works offline even if never opened first.
 */
export async function warmOfflineSnapshot(opts?: { force?: boolean }): Promise<void> {
  if (getOfflineStatus().offline) return;
  const nowMs = Date.now();
  if (!opts?.force && nowMs - lastWarmupAt < WARMUP_COOLDOWN_MS) return;
  if (warmupInFlight) return warmupInFlight;

  const run = async () => {
    try {
      const now = new Date();
      const monthStart = toISODate(new Date(now.getFullYear(), now.getMonth(), 1));
      const monthEnd = toISODate(new Date(now.getFullYear(), now.getMonth() + 1, 0));

      const batch1 = [
        "/overview",
        "/accounts",
        "/transactions?limit=2000",
        "/transactions?kind=expense&limit=2000",
        "/recurring",
        "/recurring/upcoming",
        "/deadlines",
      ];
      const batch2 = [
        "/loans",
        "/investments",
        "/settings",
        "/budgets/periods",
        "/budgets/sim-plans",
        `/budgets?start=${monthStart}&end=${monthEnd}`,
      ];

      await Promise.allSettled(
        batch1.map((p) => req<unknown>(p, undefined, { forceNetwork: true, timeoutMs: 4000 })),
      );
      if (getOfflineStatus().offline) return;
      await Promise.allSettled(
        batch2.map((p) => req<unknown>(p, undefined, { forceNetwork: true, timeoutMs: 4000 })),
      );
      if (!getOfflineStatus().offline) {
        lastWarmupAt = Date.now();
      }
    } catch {
      // Background warmup never surfaces errors to the user
    }
  };

  warmupInFlight = run().finally(() => {
    warmupInFlight = null;
  });
  return warmupInFlight;
}

/** Probes `/api/health` with a fast timeout and refreshes active pages on success. */
export async function retryConnection(): Promise<boolean> {
  if (getOfflineStatus().reconnecting) return false;
  setReconnectingState(true);
  try {
    await req<{ ok: boolean }>(
      "/health",
      { cache: "no-store" },
      { timeoutMs: HEALTH_TIMEOUT_MS, forceNetwork: true, skipCache: true },
    );
    setOfflineState(false);
    setReconnectingState(false);
    notifyReconnected();
    void warmOfflineSnapshot({ force: true });
    return true;
  } catch {
    setOfflineState(true);
    setReconnectingState(false);
    return false;
  }
}

export const api = {
  health: () => req<{ ok: boolean }>("/health"),
  overview: () => req<Overview>("/overview"),
  accounts: () => req<Account[]>("/accounts"),
  createAccount: (b: { name: string; type: string; opening_balance: number }) =>
    req<Account>("/accounts", { method: "POST", body: JSON.stringify(b) }),
  deleteAccount: (id: number) => req<{ ok: boolean }>(`/accounts/${id}`, { method: "DELETE" }),
  transactions: (q = "") => req<Tx[]>(`/transactions${q}`),
  createTransaction: (b: { account_id: number; kind: string; name: string; amount: number; date: string; category?: string }) =>
    req<Tx>("/transactions", { method: "POST", body: JSON.stringify(b) }),
  updateTransaction: (id: number, b: { account_id: number; kind: string; name: string; amount: number; date: string; category?: string }) =>
    req<Tx>(`/transactions/${id}`, { method: "PATCH", body: JSON.stringify(b) }),
  deleteTransaction: (id: number) => req<{ ok: boolean }>(`/transactions/${id}`, { method: "DELETE" }),
  recurring: () => req<Recurring[]>("/recurring"),
  upcomingRecurring: () => req<Recurring[]>("/recurring/upcoming"),
  createRecurring: (b: object) => req<Recurring>("/recurring", { method: "POST", body: JSON.stringify(b) }),
  toggleRecurring: (id: number, active: boolean) =>
    req<Recurring>(`/recurring/${id}`, { method: "PATCH", body: JSON.stringify({ active }) }),
  deleteRecurring: (id: number) => req<{ ok: boolean }>(`/recurring/${id}`, { method: "DELETE" }),
  deadlines: () => req<Deadline[]>("/deadlines"),
  createDeadline: (b: object) => req<Deadline>("/deadlines", { method: "POST", body: JSON.stringify(b) }),
  toggleDeadline: (id: number, done: boolean) =>
    req<Deadline>(`/deadlines/${id}`, { method: "PATCH", body: JSON.stringify({ done }) }),
  deleteDeadline: (id: number) => req<{ ok: boolean }>(`/deadlines/${id}`, { method: "DELETE" }),
  report: (account: string, start: string, end: string) =>
    req<Report>(`/reports/summary?account_id=${account}&start=${start}&end=${end}`),
  statements: (account: string, start: string, end: string) =>
    req<Tx[]>(`/statements?account_id=${account}&start=${start}&end=${end}`),
  loans: () => req<LoanOverview>("/loans"),
  createLoan: (b: LoanInput) => req<Loan>("/loans", { method: "POST", body: JSON.stringify(b) }),
  updateLoan: (id: number, b: Partial<LoanInput>) =>
    req<Loan>(`/loans/${id}`, { method: "PATCH", body: JSON.stringify(b) }),
  deleteLoan: (id: number) => req<{ ok: boolean; payments_deleted: number }>(`/loans/${id}`, { method: "DELETE" }),
  addLoanPayment: (loanId: number, b: { amount: number; date: string; note?: string }) =>
    req<Loan>(`/loans/${loanId}/payments`, { method: "POST", body: JSON.stringify(b) }),
  deleteLoanPayment: (loanId: number, paymentId: number) =>
    req<Loan>(`/loans/${loanId}/payments/${paymentId}`, { method: "DELETE" }),
  budgets: (month: string) => req<BudgetOverview>(`/budgets?month=${month}`),
  budgetsRange: (start: string, end: string) => req<BudgetOverview>(`/budgets?start=${start}&end=${end}`),
  budgetPeriods: () => req<BudgetPeriod[]>("/budgets/periods"),
  saveBudgetPeriod: (b: { start_date: string; end_date: string; total_limit: number | null; note?: string; allocations: { category: string; limit_amount: number }[] }) =>
    req<BudgetOverview>("/budgets/period", { method: "PUT", body: JSON.stringify(b) }),
  clearBudgetPeriod: (start: string, end: string) =>
    req<{ ok: boolean; deleted: number }>(`/budgets/period?start=${start}&end=${end}`, { method: "DELETE" }),
  copyPreviousBudgetsRange: (start: string, end: string) =>
    req<{ ok: boolean; copied: number; from_start: string | null; from_end: string | null }>(`/budgets/copy-previous?start=${start}&end=${end}`, { method: "POST" }),
  // Simulator-only plans: saved scenarios that never touch real budgets.
  simPlans: () => req<SimPlan[]>("/budgets/sim-plans"),
  createSimPlan: (b: SimPlanInput) => req<SimPlan>("/budgets/sim-plans", { method: "POST", body: JSON.stringify(b) }),
  updateSimPlan: (id: number, b: SimPlanInput) => req<SimPlan>(`/budgets/sim-plans/${id}`, { method: "PUT", body: JSON.stringify(b) }),
  deleteSimPlan: (id: number) => req<{ ok: boolean }>(`/budgets/sim-plans/${id}`, { method: "DELETE" }),
  createBudget: (b: { month?: string; start_date?: string; end_date?: string; category: string; account_id?: number | null; limit_amount: number; note?: string }) =>
    req<Budget>("/budgets", { method: "POST", body: JSON.stringify(b) }),
  updateBudget: (id: number, b: Partial<{ month: string; start_date: string; end_date: string; category: string; account_id: number | null; limit_amount: number; note: string }>) =>
    req<Budget>(`/budgets/${id}`, { method: "PATCH", body: JSON.stringify(b) }),
  deleteBudget: (id: number) => req<{ ok: boolean }>(`/budgets/${id}`, { method: "DELETE" }),
  copyPreviousBudgets: (month: string) =>
    req<{ ok: boolean; copied: number; from_month: string | null }>(`/budgets/copy-previous?month=${month}`, { method: "POST" }),
  investments: () => req<InvestmentOverview>("/investments"),
  createInvestment: (b: InvestmentInput) => req<Investment>("/investments", { method: "POST", body: JSON.stringify(b) }),
  updateInvestment: (id: number, b: Partial<InvestmentInput>) =>
    req<Investment>(`/investments/${id}`, { method: "PATCH", body: JSON.stringify(b) }),
  deleteInvestment: (id: number) => req<{ ok: boolean }>(`/investments/${id}`, { method: "DELETE" }),
  syncInvestmentExpenses: () =>
    req<{ ok: boolean; created: number; updated: number; linked_existing: number; unlinked: number; groups: number; tx_count: number; total: number }>(
      "/investments/sync-expenses", { method: "POST" }),
  // DB-backed settings (synced in the database, never browser storage)
  settings: () => req<Record<string, string>>("/settings"),
  setSetting: (key: string, value: string) =>
    req<{ key: string; value: string }>(`/settings/${encodeURIComponent(key)}`, { method: "PUT", body: JSON.stringify({ value }) }),
  deleteSetting: (key: string) =>
    req<{ ok: boolean }>(`/settings/${encodeURIComponent(key)}`, { method: "DELETE" }),
};

export interface Account {
  id: number;
  name: string;
  type: string;
  opening_balance: number;
  current_balance: number;
  created_at: string;
}
export interface Tx {
  id: number;
  account_id: number;
  account_name?: string;
  kind: "income" | "expense";
  name: string;
  amount: number;
  date: string;
  category?: string;
  created_at: string;
}
export interface Recurring {
  id: number;
  account_id: number;
  account_name?: string;
  title: string;
  amount: number;
  kind: "income" | "expense";
  category?: string;
  start_date: string;
  recurrence: string;
  next_due: string;
  last_generated: string | null;
  active: number;
}
export interface Deadline {
  id: number;
  title: string;
  description: string;
  amount: number;
  due_date: string;
  done: number;
  overdue?: boolean;
}
export interface LoanPayment {
  id: number;
  loan_id: number;
  amount: number;
  date: string;
  note: string;
  created_at: string;
}
export interface LoanInput {
  person: string;
  principal: number;
  start_date: string;
  due_date: string | null;
  note: string;
}
export interface Loan extends LoanInput {
  id: number;
  repaid: number;
  pending: number;
  pct_paid: number;
  settled: boolean;
  overdue: boolean;
  payments: LoanPayment[];
}
export interface LoansSummary {
  count: number;
  active: number;
  settled: number;
  overdue: number;
  principal_total: number;
  repaid_total: number;
  pending_total: number;
}
export interface LoanOverview {
  loans: Loan[];
  summary: LoansSummary;
}
export interface Overview {
  total_balance: number;
  accounts: Account[];
  total_income: number;
  total_expense: number;
  net: number;
  overdue_deadlines: number;
  active_recurring: number;
}
export interface Report {
  total_income: number;
  total_expense: number;
  net: number;
  total_balance: number;
  daily: { date: string; income: number; expense: number; net: number; daily_net?: number }[];
  by_account: { id: number; name: string; income: number; expense: number; count: number }[];
  by_category: { category: string; expense: number; count: number }[];
}

export interface Budget {
  id: number;
  month: string;
  start_date?: string | null;
  end_date?: string | null;
  category: string;
  account_id: number | null;
  account_name?: string | null;
  limit_amount: number;
  note: string;
  spent: number;
  remaining: number;
  pct_used: number;
  status: "ok" | "warning" | "over";
  tx_count: number;
  projected_spend: number;
  projected_over: number;
  days_in_month: number;
  days_elapsed: number;
  days_left: number;
  safe_per_day: number;
  recent: { id: number; name: string; amount: number; date: string; category?: string; account_name?: string }[];
}
export interface BudgetOverview {
  month: string;
  start_date?: string;
  end_date?: string;
  budgets: Budget[];
  summary: {
    month: string;
    start_date: string;
    end_date: string;
    days_total: number;
    days_in_month: number;
    days_elapsed: number;
    days_left: number;
    income: number;
    expense: number;
    net: number;
    savings_rate: number | null;
    overall_limit: number | null;
    total_limit: number | null;
    overall_spent: number;
    allocated_total: number;
    unallocated: number | null;
    over_allocated: boolean;
    allocated_spent_total: number;
    category_budgets_total: number;
    category_spent_total: number;
    over_count: number;
    warning_count: number;
  };
  unbudgeted: { category: string; spent: number; count: number }[];
}
export interface SimPlanAllocation { category: string; amount: number }
export interface SimPlanInput { name: string; total: number; allocations: SimPlanAllocation[] }
export interface SimPlan extends SimPlanInput {
  id: number;
  created_at: string;
  updated_at: string;
}
export interface BudgetPeriod {
  start_date: string;
  end_date: string;
  total_limit: number | null;
  rows_count: number;
  spent: number;
}

export type InvestmentType = "SIP" | "Mutual Fund" | "Stock" | "Bond" | "IPO" | "FD" | "PPF/EPF" | "Gold" | "Other";
export const INVESTMENT_TYPES: InvestmentType[] = ["SIP", "Mutual Fund", "Stock", "Bond", "IPO", "FD", "PPF/EPF", "Gold", "Other"];
export interface InvestmentInput {
  name: string;
  type: string;
  invested: number;
  current_value: number;
  monthly_contribution: number;
  expected_return: number;
  start_date: string | null;
  notes: string;
}
export interface Investment extends InvestmentInput {
  id: number;
  gain: number;
  gain_pct: number | null;
  source_tx_ids?: number[];
  synced_from_expenses?: boolean;
}
export interface ExpenseInvestmentGroup {
  name: string;
  total: number;
  count: number;
  first_date: string;
  last_date: string;
  investment_id: number | null;
}
export interface InvestmentOverview {
  investments: Investment[];
  summary: {
    count: number;
    total_invested: number;
    total_current: number;
    total_gain: number;
    gain_pct: number | null;
    monthly_total: number;
  };
  by_type: { type: string; invested: number; current: number; count: number }[];
  from_expenses?: {
    total: number;
    count: number;
    groups: ExpenseInvestmentGroup[];
  };
}

export const fmtMoney = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(n ?? 0);

/** Compact axis labels for charts, e.g. ₹50K — negatives read “−₹1.8K”. */
export const fmtMoneyShort = (n: number) => {
  const value = n ?? 0;
  const compact = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(Math.abs(value));
  return value < 0 ? `−${compact}` : compact;
};

/** Local (not UTC) YYYY-MM-DD, so “today” is correct near midnight. */
export const toISODate = (d: Date) => {
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
export const todayISO = () => toISODate(new Date());

/** Calendar months ending with the current one, oldest first — chart buckets. */
export const recentMonths = (count = 6) =>
  Array.from({ length: count }, (_, i) => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - (count - 1 - i));
    return {
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      label: d.toLocaleDateString("en-IN", { month: "short" }),
    };
  });

/** "2026-12-12" -> "12 Dec 2026" (parsed manually, no timezone shift). */
export const fmtDate = (iso?: string) => {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};

export const EXPENSE_CATEGORIES = [
  "General", "Food & Dining", "Groceries", "Transport", "Bills & Utilities",
  "Rent", "Shopping", "Entertainment", "Health", "Education", "Travel", "Investment", "Other",
];
export const INCOME_CATEGORIES = ["General", "Salary", "Business", "Interest", "Refund", "Gift", "Other"];

export const categoryOf = (t: Tx) => t.category?.trim() || "General";

/** Download rows as a CSV file (client-side export from already-fetched data). */
export function downloadCSV(filename: string, rows: (string | number)[][]) {
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob([rows.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
