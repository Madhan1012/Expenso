import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Account, Tx } from "../src/api/client.ts";
import {
  deriveOverviewFromCache,
  deriveReportFromLedger,
  deriveStatementsFromLedger,
  deriveTransactionsFromLedger,
  formatSyncAge,
  isOfflineNetworkError,
} from "../src/services/offlineCache.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
}

// 1. Tailscale-OFF / offline error detection
check("isOfflineNetworkError identifies AbortError, TypeError, and 502/503/504", () => {
  const abortErr = new DOMException("The operation was aborted.", "AbortError");
  assert.equal(isOfflineNetworkError(abortErr), true);
  assert.equal(isOfflineNetworkError(new TypeError("Load failed")), true);
  assert.equal(isOfflineNetworkError(new TypeError("Failed to fetch")), true);
  assert.equal(isOfflineNetworkError(new Error("Request failed (502)")), true);
  assert.equal(isOfflineNetworkError(new Error("Request failed (503)")), true);
  assert.equal(isOfflineNetworkError(new Error("Request failed (504)")), true);
  assert.equal(isOfflineNetworkError(new Error("Request failed (400)")), false);
  assert.equal(isOfflineNetworkError(new Error("Account not found")), false);
  assert.equal(isOfflineNetworkError(null), false);
});

const accounts: Account[] = [
  { id: 1, name: "Main Checking", type: "checking", opening_balance: 10000, current_balance: 15000, created_at: "2026-01-01" },
  { id: 2, name: "Bank Minimum Balance", type: "savings", opening_balance: 5000, current_balance: 5000, created_at: "2026-01-01" },
  { id: 3, name: "Locked Reserve", type: "unusable", opening_balance: 2000, current_balance: 2000, created_at: "2026-01-01" },
  { id: 4, name: "Cash", type: "cash", opening_balance: 1000, current_balance: 2500, created_at: "2026-01-01" },
];

const txs: Tx[] = [
  { id: 1, account_id: 1, account_name: "Main Checking", kind: "income", name: "Salary", amount: 50000, date: "2026-12-01", category: "Salary", created_at: "2026-12-01T09:00:00Z" },
  { id: 2, account_id: 1, account_name: "Main Checking", kind: "expense", name: "Rent", amount: 12000, date: "2026-12-02", category: "Rent", created_at: "2026-12-02T09:00:00Z" },
  { id: 3, account_id: 4, account_name: "Cash", kind: "expense", name: "Coffee", amount: 250, date: "2026-12-05", category: "Food & Dining", created_at: "2026-12-05T09:00:00Z" },
  { id: 4, account_id: 1, account_name: "Main Checking", kind: "expense", name: "Misc", amount: 500, date: "2026-12-05", category: "", created_at: "2026-12-05T10:00:00Z" },
];

// 2. Offline transactions derivation
check("deriveTransactionsFromLedger filters by kind, date, account, search, and sorts", () => {
  const expenses = deriveTransactionsFromLedger(
    txs,
    new URLSearchParams("kind=expense&start=2026-12-02&end=2026-12-05"),
  );
  assert.deepEqual(expenses.map((t) => t.id), [4, 3, 2]);

  const cashOnly = deriveTransactionsFromLedger(
    txs,
    new URLSearchParams("account_id=4&search=cof"),
  );
  assert.deepEqual(cashOnly.map((t) => t.id), [3]);

  const byAmountAsc = deriveTransactionsFromLedger(
    txs,
    new URLSearchParams("kind=expense&sort=amount&order=asc"),
  );
  assert.deepEqual(byAmountAsc.map((t) => t.id), [3, 4, 2]);
});

// 3. Offline statements derivation
check("deriveStatementsFromLedger filters by account and date range in descending order", () => {
  const rows = deriveStatementsFromLedger(
    txs,
    new URLSearchParams("account_id=1&start=2026-12-01&end=2026-12-04"),
  );
  assert.deepEqual(rows.map((t) => t.id), [2, 1]);
});

// 4. Offline report derivation (matches backend Bank Minimum Balance / unusable exclusion)
check("deriveReportFromLedger computes totals, cumulative daily net, and balance exclusions", () => {
  const allReport = deriveReportFromLedger(
    accounts,
    txs,
    new URLSearchParams("account_id=all&start=2026-12-01&end=2026-12-31"),
  );
  assert.equal(allReport.total_income, 50000);
  assert.equal(allReport.total_expense, 12750);
  assert.equal(allReport.net, 37250);
  // 15000 (Main Checking) + 2500 (Cash); excludes Bank Minimum Balance & unusable
  assert.equal(allReport.total_balance, 17500);
  assert.equal(allReport.daily.length, 3);
  assert.equal(allReport.daily[2].net, 37250);
  assert.equal(allReport.by_category[0].category, "Rent");
  assert.equal(allReport.by_category.find((c) => c.category === "General")?.expense, 500);

  const singleReport = deriveReportFromLedger(
    accounts,
    txs,
    new URLSearchParams("account_id=2&start=2026-12-01&end=2026-12-31"),
  );
  // Selecting Bank Minimum Balance directly still returns its own balance
  assert.equal(singleReport.total_balance, 5000);
});

// 5. Offline overview derivation
check("deriveOverviewFromCache computes total balance, overdue deadlines, and active recurring", () => {
  const ov = deriveOverviewFromCache(
    accounts,
    txs,
    [
      { done: 0, due_date: "2026-12-01" },
      { done: 1, due_date: "2026-12-01" },
      { done: 0, due_date: "2026-12-30" },
    ],
    [{ active: 1 }, { active: 0 }, { active: 1 }],
    "2026-12-27",
  );
  assert.equal(ov.total_balance, 17500);
  assert.equal(ov.total_income, 50000);
  assert.equal(ov.total_expense, 12750);
  assert.equal(ov.overdue_deadlines, 1);
  assert.equal(ov.active_recurring, 2);
});

// 6. Sync age formatting
check("formatSyncAge formats null, recent, and older ISO timestamps", () => {
  assert.equal(formatSyncAge(null), "never synced");
  assert.equal(formatSyncAge(new Date(Date.now() - 10_000).toISOString()), "just now");
  assert.equal(formatSyncAge(new Date(Date.now() - 5 * 60_000).toISOString()), "5m ago");
  assert.equal(formatSyncAge(new Date(Date.now() - 3 * 3600_000).toISOString()), "3h ago");
});

// 7. Built Service Worker manifest verification
check("dist/sw.js has injected deterministic build hash and complete precache manifest", () => {
  const swPath = path.resolve(import.meta.dirname, "../dist/sw.js");
  assert.ok(fs.existsSync(swPath), "frontend/dist/sw.js must exist after build");
  const sw = fs.readFileSync(swPath, "utf-8");
  assert.ok(!sw.includes("__BUILD_HASH__"), "dist/sw.js must not contain raw __BUILD_HASH__");
  assert.ok(!sw.includes("__PRECACHE_URLS__"), "dist/sw.js must not contain raw __PRECACHE_URLS__");
  assert.match(sw, /const CACHE_NAME = 'expenso-shell-[0-9a-f]{10}';/);

  const match = sw.match(/const PRECACHE_URLS = (\[.*\]);/);
  assert.ok(match, "PRECACHE_URLS array must be present");
  const urls = JSON.parse(match[1]) as string[];
  assert.ok(urls.includes("/"), "precache includes /");
  assert.ok(urls.includes("/index.html"), "precache includes /index.html");
  assert.ok(urls.includes("/manifest.webmanifest"), "precache includes /manifest.webmanifest");
  assert.ok(urls.some((u) => /^\/assets\/index-.*\.js$/.test(u)), "precache includes main JS chunk");
  assert.ok(urls.some((u) => /^\/assets\/index-.*\.css$/.test(u)), "precache includes main CSS chunk");
  assert.ok(urls.some((u) => /^\/assets\/geist-latin-.*\.woff2$/.test(u)), "precache includes Geist latin woff2 fonts");
});

console.log(`Offline checks passed (${passed}/${passed})`);
