import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { retryConnection } from "../api/client";
import { formatSyncAge, useOfflineStatus } from "../services/offlineCache";

function WifiOffIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 2l20 20" />
      <path d="M8.5 16.5a5 5 0 0 1 7 0" />
      <path d="M5 12.859a10 10 0 0 1 5.17-2.69" />
      <path d="M19 12.859a10 10 0 0 0-2.007-1.523" />
      <path d="M2 8.82a15 15 0 0 1 4.177-2.643" />
      <path d="M22 8.82a15 15 0 0 0-11.288-3.764" />
      <line x1="12" y1="20" x2="12.01" y2="20" />
    </svg>
  );
}

interface NavItem {
  to: string;
  label: string;
  shortLabel?: string;
  desc?: string;
  icon: IconName;
}

type IconName =
  | "dashboard"
  | "expenses"
  | "budgets"
  | "investments"
  | "reports"
  | "accounts"
  | "loans"
  | "statements"
  | "more";

function NavIcon({ name }: { name: IconName }) {
  const common = {
    width: 20,
    height: 20,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.85,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "dashboard":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </svg>
      );
    case "expenses":
      return (
        <svg {...common}>
          <path d="M5 4h14v16l-2.5-1.6L14 20l-2-1.6L10 20l-2.5-1.6L5 20V4z" />
          <path d="M9 9h6M9 13h4" />
        </svg>
      );
    case "budgets":
      return (
        <svg {...common}>
          <path d="M21 12A9 9 0 1 1 12 3v9z" />
          <path d="M15 3.5A9 9 0 0 1 20.5 9H15z" />
        </svg>
      );
    case "investments":
      return (
        <svg {...common}>
          <path d="M3 17l6-6 4 4 8-8" />
          <path d="M15 7h6v6" />
        </svg>
      );
    case "reports":
      return (
        <svg {...common}>
          <path d="M4 20h16" />
          <rect x="6" y="11" width="3" height="6" rx="1" />
          <rect x="11" y="7" width="3" height="10" rx="1" />
          <rect x="16" y="4" width="3" height="13" rx="1" />
        </svg>
      );
    case "accounts":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <path d="M3 10h18" />
          <path d="M7 15h4" />
        </svg>
      );
    case "loans":
      return (
        <svg {...common}>
          <path d="M7 7h11l-3-3" />
          <path d="M17 17H6l3 3" />
          <path d="M18 7l-3 3M6 17l3-3" />
        </svg>
      );
    case "statements":
      return (
        <svg {...common}>
          <path d="M6 3h9l4 4v14H6z" />
          <path d="M15 3v4h4M9 12h6M9 16h6" />
        </svg>
      );
    case "more":
      return (
        <svg {...common}>
          <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

/** Daily-use destinations stay in the desktop/iPad bar; everything else lives under More. */
const primary: NavItem[] = [
  { to: "/", label: "Dashboard", shortLabel: "Home", icon: "dashboard" },
  { to: "/expenses", label: "Expenses", shortLabel: "Expenses", icon: "expenses" },
  { to: "/budgets", label: "Budget", shortLabel: "Budget", icon: "budgets" },
  { to: "/investments", label: "Investments", shortLabel: "Invest", icon: "investments" },
  { to: "/reports", label: "Reports", shortLabel: "Reports", desc: "Income, spending & balance charts", icon: "reports" },
];

const more: NavItem[] = [
  { to: "/accounts", label: "Accounts", desc: "Balances, recurring & deadlines", icon: "accounts" },
  { to: "/loans", label: "Loans", desc: "Standalone money lent ledger", icon: "loans" },
  { to: "/statements", label: "Statements", desc: "Running balance & CSV export", icon: "statements" },
];

/** Mobile bottom tab bar stays at 5 tabs (4 core + More sheet with Reports/Accounts/Loans/Statements). */
const mobileTabs: NavItem[] = primary.slice(0, 4);
const mobileMore: NavItem[] = [primary[4], ...more];
const allRoutes: NavItem[] = [...primary, ...more];

function isRouteActive(pathname: string, to: string) {
  return to === "/" ? pathname === "/" : pathname === to || pathname.startsWith(`${to}/`);
}

function MoreMenu() {
  const [openPath, setOpenPath] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  const open = openPath === pathname;
  const active = more.some((l) => isRouteActive(pathname, l.to));

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpenPath(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenPath(null); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="nav-more" ref={wrap}>
      <button
        type="button"
        className={`nav-more-btn${active ? " active" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpenPath((p) => (p === pathname ? null : pathname))}
      >
        More
        <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <div className="nav-menu" role="menu">
          {more.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              role="menuitem"
              className={({ isActive }) => (isActive ? "active" : "")}
              onClick={() => setOpenPath(null)}
            >
              {l.label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

function MobileBottomNav() {
  const [sheetPath, setSheetPath] = useState<string | null>(null);
  const { pathname } = useLocation();
  const sheetOpen = sheetPath === pathname;
  const moreActive = mobileMore.some((l) => isRouteActive(pathname, l.to));

  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSheetPath(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sheetOpen]);

  return (
    <>
      {sheetOpen && (
        <div className="mobile-sheet-backdrop" onClick={() => setSheetPath(null)}>
          <div
            className="mobile-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="More destinations"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mobile-sheet-handle" aria-hidden="true" />
            <div className="row" style={{ marginBottom: 10 }}>
              <strong style={{ fontSize: 16 }}>More</strong>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => setSheetPath(null)}
                aria-label="Close menu"
              >
                ✕
              </button>
            </div>
            <div className="mobile-sheet-list">
              {mobileMore.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) => `mobile-sheet-item${isActive ? " active" : ""}`}
                  onClick={() => setSheetPath(null)}
                >
                  <span className="mobile-sheet-icon"><NavIcon name={item.icon} /></span>
                  <span className="mobile-sheet-text">
                    <strong>{item.label}</strong>
                    {item.desc && <span className="muted">{item.desc}</span>}
                  </span>
                </NavLink>
              ))}
            </div>
          </div>
        </div>
      )}

      <nav className="mobile-tabbar" aria-label="Primary navigation">
        {mobileTabs.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === "/"}
            className={({ isActive }) => `mobile-tab${isActive ? " active" : ""}`}
          >
            <NavIcon name={item.icon} />
            <span>{item.shortLabel ?? item.label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={`mobile-tab${moreActive || sheetOpen ? " active" : ""}`}
          aria-expanded={sheetOpen}
          aria-haspopup="dialog"
          onClick={() => setSheetPath((p) => (p === pathname ? null : pathname))}
        >
          <NavIcon name="more" />
          <span>More</span>
        </button>
      </nav>
    </>
  );
}

export default function Layout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const current = allRoutes.find((r) => isRouteActive(pathname, r.to));
  const { offline, reconnecting, lastSyncedAt, persisted } = useOfflineStatus();
  const [toast, setToast] = useState<{ text: string; kind: "success" | "info" } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string, kind: "success" | "info" = "info") => {
    setToast({ text, kind });
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
  }, []);

  const handleRetry = useCallback(async (opts?: { silent?: boolean }) => {
    const ok = await retryConnection();
    if (ok) {
      showToast("Reconnected to Expenso server", "success");
    } else if (!opts?.silent) {
      showToast("Server offline — reconnect Tailscale or network to sync", "info");
    }
  }, [showToast]);

  // Automatically probe for reconnection when network returns or user switches
  // back from the Tailscale app on iPhone/iPad/desktop.
  useEffect(() => {
    if (!offline) return;
    const onOnline = () => { void handleRetry({ silent: true }); };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void handleRetry({ silent: true });
      }
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [offline, handleRetry]);

  return (
    <div className="app-shell">
      <nav className="nav">
        <div className="nav-inner">
          <NavLink to="/" className="brand" aria-label="Expenso — Dashboard">Expenso<span>.</span></NavLink>
          <div className="nav-mobile-right">
            {offline && (
              <button
                type="button"
                className="offline-pill"
                onClick={() => void handleRetry()}
                disabled={reconnecting}
                aria-label="Server offline — tap to reconnect"
                title="Server offline — tap to retry connection"
              >
                <span className={reconnecting ? "offline-pulse" : ""}><WifiOffIcon size={13} /></span>
                <span>{reconnecting ? "Connecting…" : "Offline"}</span>
              </button>
            )}
            {current && <span className="mobile-nav-crumb">{current.label}</span>}
          </div>
          <div className="nav-links">
            <div className="links">
              {primary.map((l) => (
                <NavLink key={l.to} to={l.to} className={({ isActive }) => (isActive ? "active" : "")} end={l.to === "/"}>
                  {l.label}
                </NavLink>
              ))}
            </div>
            <MoreMenu />
            {offline && (
              <button
                type="button"
                className="offline-pill"
                onClick={() => void handleRetry()}
                disabled={reconnecting}
                aria-label="Server offline — click to reconnect"
                title="Server offline — click to retry connection"
              >
                <span className={reconnecting ? "offline-pulse" : ""}><WifiOffIcon size={13} /></span>
                <span>{reconnecting ? "Connecting…" : "Offline"}</span>
              </button>
            )}
          </div>
        </div>
      </nav>
      <main className="container">
        {offline && (
          <div className="offline-banner" role="status">
            <div className="offline-banner-text">
              <WifiOffIcon size={15} />
              <span>
                <strong>Offline mode</strong> — showing cached data
                {lastSyncedAt ? ` (synced ${formatSyncAge(lastSyncedAt)})` : ""} · read-only until Tailscale or network reconnects.
              </span>
            </div>
            <button
              type="button"
              className="btn small"
              onClick={() => void handleRetry()}
              disabled={reconnecting}
            >
              {reconnecting ? "Connecting…" : "Retry"}
            </button>
          </div>
        )}
        {children}
      </main>
      <footer className="footer">
        Expenso · all amounts in ₹ (INR)
        {lastSyncedAt ? ` · cached locally (${formatSyncAge(lastSyncedAt)}${persisted ? ", persistent" : ""})` : ""}
      </footer>
      {toast && (
        <div className={`offline-toast${toast.kind === "success" ? " success" : ""}`} role="status" aria-live="polite">
          {toast.text}
        </div>
      )}
      <MobileBottomNav />
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="grid">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="card"><div className="skeleton" style={{ height: 56 }} /></div>
      ))}
    </div>
  );
}

export function Loading() {
  return <div className="spinner" aria-label="Loading" />;
}
