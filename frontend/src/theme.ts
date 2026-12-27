/**
 * Single source of truth for Expenso's colour system.
 *
 * Every chart, pill, status and accent pulls from here (CSS variables are
 * injected from these values at boot), so a category keeps the same colour on
 * the dashboard, reports, budgets and investments instead of each screen
 * inventing its own palette.
 */

export const C = {
  /* surfaces & type */
  bg: "#f4f7f6",
  card: "#ffffff",
  ink: "#12201d",
  muted: "#5f6f6b",
  border: "#e2e9e7",
  borderSoft: "#eef3f1",

  /* brand */
  accent: "#0f766e",
  accentHover: "#0b5d57",
  accentSoft: "#e6f2f0",
  accentRing: "rgba(15, 118, 110, 0.18)",

  /* semantic */
  income: "#167a4a",
  incomeSoft: "#e6f4ec",
  expense: "#b42318",
  expenseSoft: "#fdecea",
  warning: "#9a6700",
  warningSoft: "#fdf3df",

  /* chart support */
  neutral: "#c7d1cf",
  grid: "#e6ecea",
  invested: "#64748b",
  gains: "#0f766e",
} as const;

/** Categorical chart palette — ordered for adequate separation in pie charts. */
export const CHART_COLORS = [
  "#0f766e", // teal
  "#2563eb", // blue
  "#d97706", // amber
  "#7c3aed", // violet
  "#0891b2", // cyan
  "#be123c", // rose
  "#4d7c0f", // olive
  "#c2410c", // burnt orange
  "#db2777", // pink
  "#475569", // slate
  "#4338ca", // indigo
  "#65a30d", // lime
] as const;

/** Hover wash behind bars on chart tooltips (accent at low opacity). */
export const CHART_CURSOR = "rgba(15, 118, 110, 0.06)";

/** Fixed category colours so the same category looks identical everywhere. */
const CATEGORY_COLORS: Record<string, string> = {
  general: "#475569",
  "food & dining": "#d97706",
  groceries: "#4d7c0f",
  transport: "#2563eb",
  "bills & utilities": "#0891b2",
  rent: "#7c3aed",
  shopping: "#be123c",
  entertainment: "#db2777",
  health: "#0f766e",
  education: "#4338ca",
  travel: "#c2410c",
  other: "#64748b",

  salary: "#0f766e",
  business: "#2563eb",
  interest: "#4d7c0f",
  refund: "#0891b2",
  gift: "#7c3aed",
  loan: "#9a6700",
  "loan-mom": "#b45309",
  investment: "#0f766e",
  subscription: "#7c3aed",
};

/** Deterministic colour for any label — never random per render or per page. */
export function colorFor(name: string): string {
  const key = (name || "General").trim();
  const mapped = CATEGORY_COLORS[key.toLowerCase()];
  if (mapped) return mapped;
  let hash = 7;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return CHART_COLORS[hash % CHART_COLORS.length];
}

const TOKENS: Record<string, string> = {
  "--bg": C.bg,
  "--card": C.card,
  "--text": C.ink,
  "--muted": C.muted,
  "--border": C.border,
  "--border-soft": C.borderSoft,
  "--accent": C.accent,
  "--accent-hover": C.accentHover,
  "--accent-soft": C.accentSoft,
  "--accent-ring": C.accentRing,
  "--green": C.income,
  "--green-soft": C.incomeSoft,
  "--red": C.expense,
  "--red-soft": C.expenseSoft,
  "--amber": C.warning,
  "--amber-soft": C.warningSoft,
  "--neutral": C.neutral,
  "--grid": C.grid,
  "--chart-1": CHART_COLORS[0],
  "--chart-2": CHART_COLORS[1],
  "--chart-3": CHART_COLORS[2],
  "--chart-4": CHART_COLORS[3],
  "--chart-5": CHART_COLORS[4],
  "--chart-6": CHART_COLORS[5],
};

/** Push the palette into CSS variables so markup and charts share one theme. */
export function applyTheme() {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  for (const [name, value] of Object.entries(TOKENS)) root.style.setProperty(name, value);
}
