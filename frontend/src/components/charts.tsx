import type { ReactNode } from "react";
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from "recharts";
import { fmtDate, fmtMoney } from "../api/client";

/* ---------- tooltips ---------- */

export function MoneyTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  const title = label === undefined || label === null
    ? null
    : /^\d{4}-\d{2}-\d{2}$/.test(String(label)) ? fmtDate(String(label)) : String(label);
  return (
    <div className="chart-tooltip">
      {title && <div className="chart-tooltip-title">{title}</div>}
      {payload.map((p: any, i: number) => (
        <div key={`${p.dataKey ?? p.name}-${i}`} className="chart-tooltip-row">
          <span>{p.name}</span>
          <strong>{fmtMoney(Number(p.value ?? 0))}</strong>
        </div>
      ))}
    </div>
  );
}

function DonutTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const slice = payload[0]?.payload;
  if (!slice) return null;
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{slice.name}</div>
      <div className="chart-tooltip-row"><span>Amount</span><strong>{fmtMoney(Number(slice.value ?? 0))}</strong></div>
      {slice.note && <div className="chart-tooltip-row"><span>Note</span><strong>{slice.note}</strong></div>}
    </div>
  );
}

/* ---------- donut ---------- */

export interface DonutSlice {
  name: string;
  value: number;
  color: string;
  note?: string;
}

export function Donut({
  data, height = 220, centerLabel, centerValue, emptyText = "No data for this selection yet.",
}: {
  data: DonutSlice[];
  height?: number;
  centerLabel?: string;
  centerValue?: string;
  emptyText?: string;
}) {
  const visible = data.filter((d) => d.value > 0);
  const total = visible.reduce((sum, d) => sum + d.value, 0);
  if (!visible.length || total <= 0) {
    return <div className="empty chart-empty">{emptyText}</div>;
  }
  return (
    <div className="donut-wrap">
      <ResponsiveContainer width="100%" height={height}>
        <PieChart>
          <Tooltip content={<DonutTooltip />} />
          <Pie
            data={visible}
            dataKey="value"
            nameKey="name"
            innerRadius="62%"
            outerRadius="94%"
            paddingAngle={2}
            cornerRadius={5}
            strokeWidth={0}
            isAnimationActive={false}
          >
            {visible.map((slice) => <Cell key={slice.name} fill={slice.color} />)}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      {(centerValue || centerLabel) && (
        <div className="donut-center">
          <div>
            {centerValue && <strong>{centerValue}</strong>}
            {centerLabel && <div className="muted">{centerLabel}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- legend ---------- */

export interface LegendItem {
  name: string;
  value: number;
  color: string;
  note?: ReactNode;
}

export function Legend({ items, total }: { items: LegendItem[]; total?: number }) {
  const sum = total ?? items.reduce((s, i) => s + i.value, 0);
  if (!items.length) return null;
  return (
    <div className="chart-legend">
      {items.map((item) => (
        <div key={item.name} className="legend-row">
          <span className="legend-name">
            <span className="dot" style={{ background: item.color }} />
            <span className="legend-label">{item.name}</span>
            {item.note && <span className="muted legend-note">{item.note}</span>}
          </span>
          <span className="legend-value">
            {fmtMoney(item.value)}
            {sum > 0 && <span className="muted"> · {Math.round((item.value / sum) * 100)}%</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

/* ---------- layout ---------- */

export function ChartCard({
  title, sub, actions, children, className,
}: {
  title: string;
  sub?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card chart-card${className ? ` ${className}` : ""}`}>
      <div className="chart-head">
        <div>
          <h3>{title}</h3>
          {sub && <p className="chart-sub">{sub}</p>}
        </div>
        {actions && <div className="chart-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
