/** Non-component chart helpers (kept out of charts.tsx for Fast Refresh). */

export const axisProps = { fontSize: 12, tickLine: false, axisLine: false } as const;

/** Split a category list into the top N slices plus a combined remainder. */
export function topWithOther<T>(
  items: T[], n: number, name: (item: T) => string, value: (item: T) => number,
): { name: string; value: number }[] {
  const sorted = [...items].sort((a, b) => value(b) - value(a));
  const head = sorted.slice(0, n).map((item) => ({ name: name(item), value: value(item) }));
  const rest = sorted.slice(n).reduce((sum, item) => sum + value(item), 0);
  if (rest > 0) head.push({ name: "Other categories", value: rest });
  return head;
}
