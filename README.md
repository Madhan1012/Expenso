# Expenso — Personal Finance Manager

Minimal full-stack personal finance app. React + TypeScript + Vite frontend, FastAPI + SQLite backend.

Pages: Dashboard, Expenses, Budget, Investments, Reports, plus Accounts, Loans and Statements under the nav’s **More** menu.

## Requirements

- Conda environment `exp` (existing, do not create another). Has Python 3.12, FastAPI, Uvicorn.
- Node 18+ / npm. Frontend deps install locally in `frontend/`.

## Setup

```bash
# Backend deps (uses existing env only)
conda activate exp
pip install -r backend/requirements.txt  # fastapi + uvicorn, already in exp

# Frontend deps (local)
cd frontend
npm install
```

## Run

Both servers can be started together with `./run.sh` (or via the `expenso.service` systemd user unit).

Backend on `http://127.0.0.1:6004` (serves `/api`, `/docs`, and the built `frontend/dist` SPA):

```bash
cd backend
conda run -n exp uvicorn app.main:app --port 6004 --host 127.0.0.1 --proxy-headers
```

Frontend dev server on `http://127.0.0.1:6005` (proxies `/api` to `http://127.0.0.1:6004`):

```bash
cd frontend
npm run dev -- --port 6005 --host 127.0.0.1
```

## Tailscale Access (Mobile / iPad / Tailnet)

Expenso is served over Tailscale HTTPS on a single origin so the UI and `/api` work seamlessly from iPhone 13, 11" iPad, and any other tailnet device while keeping the SQLite database at `backend/data/finance.db` on this machine:

```bash
tailscale serve --bg --https=6005 http://127.0.0.1:6004
```

- **App URL:** `https://madhan-zenbook.tail4f7c3f.ts.net:6005/`
- **API base:** `https://madhan-zenbook.tail4f7c3f.ts.net:6005/api` (interactive docs at `/docs`)
- `./run.sh` automatically rebuilds `frontend/dist` whenever `frontend/src`, `frontend/index.html`, `frontend/public`, or `frontend/vite.config.ts` changes, so restarting `expenso.service` keeps the Tailscale build up to date.
- CORS allows localhost, `127.0.0.1`, Tailscale `100.x.x.x` IPs, and `*.ts.net` origins.

## Offline Mode & Local Caching (Tailscale / Network Disconnected)

Expenso boots and remains browsable even when a phone, tablet, or laptop is disconnected from Tailscale or the network:

- **Cache-first app-shell Service Worker (`frontend/public/sw.js`):** at build time, Vite injects a deterministic build hash (`expenso-shell-<hash>`) and the exact precache manifest (`/`, `/index.html`, `/manifest.webmanifest`, icons, JS/CSS chunks, and Geist `.woff2` fonts). HTML navigations and static assets are served cache-first (with background refresh for `/index.html`) so PWA launches do not hang on `.ts.net` DNS timeouts when Tailscale is off; `/api/*` stays strictly network-only at the SW layer.
- **Backend cache headers (`backend/app/main.py`):** `/assets/*` is served `public, max-age=31536000, immutable`, `/sw.js` is served `no-cache, no-store, must-revalidate`, and `/manifest.webmanifest` / `index.html` are served `no-cache`.
- **Persistent IndexedDB cache & `navigator.storage.persist()` (`frontend/src/services/offlineCache.ts`):** on boot, the app requests persistent browser storage and warms an IndexedDB snapshot (`expenso_offline_cache`, with `localStorage` fallback) covering Dashboard, Expenses, Budgets, Investments, Loans, Accounts, Reports, and Statements. API `GET` requests enforce a fast timeout (2.5s) to detect Tailscale-off even when `navigator.onLine` is `true`, then serve cached responses instantaneously—including local offline derivation for Reports, Statements, and date-filtered transactions across any date range.
- **Auto-reconnect & read-only guard (`frontend/src/components/Layout.tsx`, `frontend/src/api/client.ts`):** when disconnected, an **Offline** pill and banner show the last sync age with one-tap **Retry**, and mutations fail fast with a clear message instead of hanging. Returning to the app (`visibilitychange`) or regaining network (`online`) automatically probes `/api/health` and refreshes the active page.

## Mobile & Tablet Views

- **iPhone 13 (390×844 portrait / 844×390 landscape):** slim sticky top header, 5-tab fixed bottom bar (Home, Expenses, Budget, Invest, More) with a bottom sheet for Reports, Accounts, Loans, and Statements, bottom-sheet modals, card-based Expenses and Statements lists, safe-area insets (`viewport-fit=cover`), 44px+ touch targets, and 16px input sizing to prevent iOS Safari focus zoom.
- **11" iPad (834×1194 portrait / 1194×834 landscape):** single-row touch-friendly top navigation, full 3-column KPI cards on portrait, and adaptive workbench grids (`.cols-2-wide` stacks cleanly in portrait and expands side-by-side in landscape).

## Backend Docker (optional, no compose)

```bash
cd backend
docker build -t expenso-backend .
docker run -p 6004:6004 -v $(pwd)/data:/app/data expenso-backend
```

SQLite file lives at `backend/data/finance.db` (gitignored). `init_db()` uses `CREATE TABLE IF NOT EXISTS` and never deletes data.

## API (base `/api`)

- `GET /overview` — total + per-account balances, income/expense totals
- `GET/POST /accounts`, `DELETE /accounts/{id}` (blocked if transactions exist)
- `GET/POST /transactions?account_id&kind&search&start&end&sort&order`, `DELETE /transactions/{id}` (reverses balance)
- `GET/POST /recurring`, `GET /recurring/upcoming`, `POST /recurring/{id}/generate-due`, `PATCH` (pause/resume), `DELETE`. Recurrence: `daily_1..daily_6, weekly, monthly, yearly`. Auto-generates due transactions once (guarded by `recurring_id + date`).
- `GET/POST /deadlines?status=upcoming|overdue`, `PATCH` (done), `DELETE`
- `GET /reports/summary?account_id=all|<id>&start&end` — income, expense, net, daily series, by-account
- `GET /statements?account_id&start&end`
- `GET/POST /loans`, `GET/PATCH/DELETE /loans/{id}`, `POST /loans/{id}/payments`, `DELETE /loans/{id}/payments/{payment_id}` — standalone loans ledger (see “Dashboard & loans” below)
- `GET /budgets?start=YYYY-MM-DD&end=YYYY-MM-DD` (or legacy `?month=YYYY-MM`) — budgets for that exact period enriched with spent in the period, % used, status, projected spend and safe-per-day, plus summary (total limit, allocated/unallocated, income/net) and unbudgeted spending. `PUT /budgets/period` — atomically replace the total + category split for a period (`{start_date, end_date, total_limit, allocations[]}`; rejects duplicate slices and an “Overall” slice). `DELETE /budgets/period?start=&end=` clears a period. `GET /budgets/periods` — saved periods newest-first. `POST`/`PATCH /budgets/{id}`/`DELETE` and `POST /budgets/copy-previous?start=&end=` remain available (409 on duplicate period+category+account; periods validated, max 366 days). `GET/POST /budgets/sim-plans`, `PUT/DELETE /budgets/sim-plans/{id}` — named simulator-only plans (`{name, total, allocations[]}`, stored as JSON in `budget_sim_plans`, unique name case-insensitive, 409 on duplicate); they never touch real budgets.
- `GET /investments` — holdings with gain/gain %, totals, monthly total, by-type allocation, plus `from_expenses` (expenses categorised `Investment`, grouped by name, each flagged with its linked holding id or `null`). `POST`/`PATCH /investments/{id}`/`DELETE`. Types: SIP, Mutual Fund, Stock, Bond, IPO, FD, PPF/EPF, Gold, Other. `POST /investments/sync-expenses` — sync holdings from those expenses (grouped by name; link stored in `investments.source_tx_ids`; idempotent, prunes deleted expenses, preserves manually edited current values).

## Dashboard & loans

- **Loans page** (`/loans`): loans are a standalone ledger in their own `loans` / `loan_payments` tables — creating a loan, editing it, recording or removing a repayment **never changes any account balance, income, expense, report or budget figure**. Each loan stores borrower, principal, date lent, optional expected-return date and note; repayments are separate dated entries (any partial amount, paise allowed, capped at what is still pending; the principal can’t be edited below the amount already repaid). Loans show Pending / Overdue / Settled status with a repaid-progress bar, and can be filtered by status. The Dashboard shows a read-only summary (total still owed + top pending loans) linking to the Loans page. If money actually moves through an account, record that separately as an expense/income transaction if you want it in cash flow — the two are deliberately unlinked.
- The old transaction-derived pending-loans derivation (`Loan` / `Loan-mom` expenses minus `Loan-repayment` income, `GET /loans/pending`) has been removed, along with those category suggestions. Any historical transactions in those categories are untouched — they simply no longer feed a loans view; re-record anything still owed as a loan on the Loans page if needed.

## Budget & Investments pages

- **Budget** (`/budgets`): opens on “This month” by default; pick any period — “This month”, “Last 30 days”, a **Whole month** picker for any calendar month of any year (e.g. Dec 2026 → 1–31 Dec, 31 days), or any start/end dates — set one total limit for the period, split it across categories (each slice shows spending against its allocation), and view the split as a pie chart (Allocated vs Spent modes, incl. Unallocated / unbudgeted slices). Amounts are exact to the paise: the total and each slice accept decimals, **Split evenly** divides the total across every slice (remainder cents go to the first slices) and **Fill rest** on a slice assigns the remaining unallocated amount to it. Saved periods can be reopened from a picker. The whole total+split is saved atomically via `PUT /budgets/period` (one request, never half-saved); unsaved edits are flagged and guarded when switching periods or leaving the page. Spending in categories with no slice can be turned into a slice in one tap. Budgets are stored per exact period (`start_date`/`end_date`; legacy calendar-month budgets are backfilled to their month's first/last day). The older single overall budget on the Dashboard (`monthly_budget` setting) is unchanged and independent.
  - **Simulator** (the Planner/Simulator switch at the top): a what-if sandbox for **one fixed amount**. Type the envelope (or pick ₹10K / ₹25K / ₹50K / ₹1L), then set each category’s **rupee amount** in the split table (`₹` signs and grouping commas are tolerated, values clamp to what’s still free, and typing commits live). Each table row shows its share of the envelope and, when spending exists, real spend for that category; a footer row shows Saving (or Over envelope). The other categories stay exactly where you put them: whatever you don’t allocate is shown as **Saving** in the donut, legend, envelope bar and stat strip, and if the slices add up to more than the fixed amount those same places flag **Over envelope** (with *Use in planner* held back) until you trim. **Split evenly**, **Use actual spend** (copies this period’s real rupee spending per category) and **Reset** are one tap; categories can be added/removed. A donut, a segmented envelope bar and a *Simulated vs actual* bar chart update live, alongside per-day / per-week / largest-slice / saving facts. The working scenario persists only in `localStorage`, but it can also be saved as a **named simulator plan** (name + **Save to simulator**) — stored server-side in `budget_sim_plans`, listed under *Saved simulator plans* with total/allocated/saving, where each plan can be **Loaded** (edits are flagged until saved again; saving under an existing name asks before overwriting), **Used in planner**, or deleted. Simulator plans never touch real budgets; **Use in planner** (on the current split or any saved plan) copies the total + split into the period planner (still unsaved) so you can review and save it yourself.
- **Investments** (`/investments`): a SIP calculator plus a persisted holdings tracker on one page.
  - *SIP calculator*: sliders + exact inputs and quick-preset chips for monthly amount, return profile and duration (10–30y presets) — amounts are exact to the paise, so `1423.39` is a valid monthly SIP or lump sum; step-up, starting lump sum and inflation in collapsible advanced options; a results panel with the projected value, a contributions-vs-gains donut, money-multiple / inflation-adjusted (“today’s money”) / yearly-contribution facts, and the growth area chart below. The growth chart’s lines are toggleable chips: **Estimated value** (labelled with the step-up % when set), **After inflation** (the same value deflated to today’s money at the inflation assumption, dashed blue), **Without step-up** (the same plan as a flat monthly SIP, dashed amber; enabled once a step-up % is set), and **Your contributions**. A collapsible year-by-year table shows the same breakdown in detail (invested, value, after-inflation and without-step-up values, gains), and a “Without step-up” fact appears when a step-up is in use.
  - *Holdings*: searchable/filterable/sortable holding cards (invested vs current value, gain %, monthly contribution), added/edited in a modal with a live gain preview. Amount fields take any paise value (`1423.39`) and are stored/rounded to two decimals. Portfolio totals and the allocation donut (switchable by asset type or by holding) sit above the list. A SIP plan can be saved straight into holdings. Purchases logged as expenses with the **Investment** category (now a suggested expense category; use a consistent name per purchase, e.g. the fund or broker) appear in the *Investments in Expenses* card with Synced/Not synced status per name — **Sync from Expenses** creates a holding per name (invested = expense total, current value starts equal, type guessed from the name) or updates/link it if one already exists. Re-syncing after new or deleted Investment expenses refreshes invested amounts without duplicates or touching current values; synced holdings carry a “From Expenses” badge. The expense stays the cash-flow record; the holding is the position tracker.

## Theme & charts

- One palette for the whole app: `frontend/src/theme.ts` is the source of truth (deep-teal accent `#0f766e`, ink/muted greys, semantic income/spend/gain colours, and a 10-colour `CHART_COLORS` sequence). It is injected as CSS variables at boot by `applyTheme()` in `main.tsx`, and `styles.css` mirrors the same values under `:root` as pre-JS defaults — change both together.
- Category colours are stable: `colorFor(name)` maps known categories (Loan, Share, Food, Rent, Subscription…) to fixed colours and hashes anything else into the same chart palette, so a category looks the same on the Dashboard, Reports, Budgets and Expenses. Account, investment and other series use `CHART_COLORS` in order.
- Charts are built on shared primitives in `frontend/src/components/charts.tsx` (`MoneyTooltip`, `Donut`, `Legend`, `ChartCard`) with `axisProps` / `topWithOther` in `chartUtils.ts`. Recharts needs literal hex colours (not CSS variables) in `fill`/`stroke`, which is why pages import from `theme.ts`.
- Chart coverage: Dashboard (6-month cash-flow bars + net line, this-month category donut, cumulative net trend), Reports (income vs spending, daily net, category donut, balance trend), Budgets (allocated/spent donut + pace-vs-plan; the simulator adds a split donut, a segmented envelope bar and planned-vs-actual bars), Expenses (monthly spend bars, category donut), Statements (running balance through the period), Accounts (balances by account), Investments (portfolio allocation, SIP mix, growth).

## Notes

- Balances: `accounts.current_balance` updated atomically with each transaction insert/delete in one SQLite transaction.
- Navigation: the bar keeps the five daily destinations (Dashboard, Expenses, Budget, Investments, Reports) and folds Accounts, Loans and Statements into a **More** menu (Escape or a click outside closes it). Below 720px the menu disappears and every destination shows as a wrapped row under the brand.
- Dates stored as ISO `YYYY-MM-DD`.
- Fonts: Geist via `@fontsource/geist`.
- Charts: `recharts` via the shared primitives above.
