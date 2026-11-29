'use client';

/**
 * Dashboard charts (Recharts), following the dataviz method:
 * - form first: grouped columns for revenue vs expenses (comparison over time),
 *   an area line for cash (one series over time), horizontal bars for top expenses (ranking);
 * - categorical slots 1-2 in fixed order (validated palette, both modes);
 * - thin marks: columns <= 24px with 4px rounded data-ends, 2px lines, >= 8px end markers with a surface ring;
 * - hairline solid grid, recessive axes, one y-axis per chart;
 * - legend for >= 2 series, selective direct labels (latest value only);
 * - hover tooltips (values lead) and a table view for every chart.
 */
import type { DashboardMonth, StatementLine } from '@finsight/shared';
import type { ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCompact, formatMoney, longMonth, shortMonth } from '@/lib/format';
import { TableView } from './ui';

const AXIS_TICK = { fill: 'var(--ink-2)', fontSize: 11 };

export function Legend({
  items,
}: {
  items: Array<{ label: string; color: string; swatch?: 'square' | 'line' | 'dashed' }>;
}) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2" aria-label="Legend">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          {i.swatch === 'line' || i.swatch === 'dashed' ? (
            <span
              aria-hidden
              className="inline-block w-4"
              style={{ borderTop: `2px ${i.swatch === 'dashed' ? 'dashed' : 'solid'} ${i.color}` }}
            />
          ) : (
            <span
              aria-hidden
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ background: i.color }}
            />
          )}
          {i.label}
        </li>
      ))}
    </ul>
  );
}

interface TooltipRow {
  label: string;
  color: string;
  value: string;
}

export function TooltipBox({ title, rows }: { title: string; rows: TooltipRow[] }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-sm">
      <p className="mb-1 text-ink-2">{title}</p>
      {rows.map((r) => (
        <p key={r.label} className="flex items-center gap-2">
          <span
            aria-hidden
            className="inline-block h-0.5 w-3 rounded"
            style={{ background: r.color }}
          />
          <span className="tabular font-semibold text-ink">{r.value}</span>
          <span className="text-ink-2">{r.label}</span>
        </p>
      ))}
    </div>
  );
}

function ChartFrame({
  label,
  children,
  height = 240,
}: {
  label: string;
  children: ReactNode;
  height?: number;
}) {
  return (
    <div role="img" aria-label={label} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        {children as React.ReactElement}
      </ResponsiveContainer>
    </div>
  );
}

type Num<T> = { [K in keyof T]: T[K] extends string ? number | string : T[K] };

export function RevenueExpensesChart({
  months,
  currency,
}: {
  months: DashboardMonth[];
  currency: string;
}) {
  const data = months.map((m) => ({ ...m, rev: Number(m.revenue), exp: Number(m.expenses) }));
  const last = months.length - 1;
  const series = [
    { key: 'rev', label: 'Revenue', color: 'var(--series-1)' },
    { key: 'exp', label: 'Expenses', color: 'var(--series-2)' },
  ] as const;

  return (
    <>
      <Legend items={series.map((s) => ({ label: s.label, color: s.color }))} />
      <ChartFrame
        label={`Revenue and expenses by month, ${shortMonth(months[0]!.month)} to ${shortMonth(months[last]!.month)}`}
      >
        <BarChart
          data={data}
          barGap={2}
          barCategoryGap="28%"
          margin={{ top: 18, right: 4, left: 0, bottom: 0 }}
        >
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis
            dataKey="month"
            tickFormatter={shortMonth}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={{ stroke: 'var(--axis)' }}
            interval="preserveStartEnd"
          />
          <YAxis
            tickFormatter={(v: number) => formatCompact(v)}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={44}
          />
          <Tooltip
            cursor={{ fill: 'var(--hover)' }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <TooltipBox
                  title={longMonth(String(label))}
                  rows={series.map((s) => ({
                    label: s.label,
                    color: s.color,
                    value: formatMoney(
                      String(
                        (payload[0]!.payload as Num<DashboardMonth>)[
                          s.key === 'rev' ? 'revenue' : 'expenses'
                        ],
                      ),
                      currency,
                    ),
                  }))}
                />
              ) : null
            }
          />
          {series.map((s) => (
            // No direct labels here: the two latest-month labels collide, and the KPI tiles above state them.
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              fill={s.color}
              radius={[4, 4, 0, 0]}
              maxBarSize={24}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ChartFrame>
      <TableView
        caption="Revenue and expenses by month"
        columns={['Month', 'Revenue', 'Expenses', 'Net profit']}
        rows={months.map((m) => [
          longMonth(m.month),
          formatMoney(m.revenue, currency),
          formatMoney(m.expenses, currency),
          formatMoney(m.netProfit, currency),
        ])}
      />
    </>
  );
}

export function CashChart({ months, currency }: { months: DashboardMonth[]; currency: string }) {
  const data = months.map((m) => ({ month: m.month, cash: Number(m.cashEnd), raw: m.cashEnd }));
  const last = data.length - 1;
  return (
    <>
      <ChartFrame
        label={`Cash and bank balance at each month end; latest ${formatMoney(months[last]!.cashEnd, currency)}`}
      >
        <AreaChart data={data} margin={{ top: 18, right: 40, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis
            dataKey="month"
            tickFormatter={shortMonth}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={{ stroke: 'var(--axis)' }}
            interval="preserveStartEnd"
          />
          <YAxis
            tickFormatter={(v: number) => formatCompact(v)}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={44}
          />
          <Tooltip
            cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }}
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <TooltipBox
                  title={`End of ${longMonth(String(label))}`}
                  rows={[
                    {
                      label: 'Cash and bank',
                      color: 'var(--series-1)',
                      value: formatMoney(
                        String((payload[0]!.payload as { raw: string }).raw),
                        currency,
                      ),
                    },
                  ]}
                />
              ) : null
            }
          />
          <Area
            type="monotone"
            dataKey="cash"
            stroke="var(--series-1)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            fill="var(--series-1)"
            fillOpacity={0.1}
            isAnimationActive={false}
            activeDot={{ r: 4, fill: 'var(--series-1)', stroke: 'var(--surface)', strokeWidth: 2 }}
            dot={(p: { index?: number; cx?: number; cy?: number }) =>
              p.index === last && p.cx !== undefined && p.cy !== undefined ? (
                <g key="end">
                  <circle
                    cx={p.cx}
                    cy={p.cy}
                    r={4}
                    fill="var(--series-1)"
                    stroke="var(--surface)"
                    strokeWidth={2}
                  />
                  <text x={p.cx + 8} y={p.cy - 8} fontSize={10} fill="var(--ink-2)">
                    {formatCompact(data[last]!.cash)}
                  </text>
                </g>
              ) : (
                <g key={p.index} />
              )
            }
          />
        </AreaChart>
      </ChartFrame>
      <TableView
        caption="Month-end cash"
        columns={['Month', 'Cash and bank']}
        rows={months.map((m) => [longMonth(m.month), formatMoney(m.cashEnd, currency)])}
      />
    </>
  );
}

export function TopExpensesChart({
  lines,
  currency,
}: {
  lines: StatementLine[];
  currency: string;
}) {
  if (lines.length === 0) return <p className="text-sm text-ink-2">No expenses in this month.</p>;
  const data = lines.map((l) => ({ name: l.name, value: Number(l.amount), raw: l.amount }));
  return (
    <>
      <ChartFrame
        label={`Largest expenses this month: ${lines.map((l) => l.name).join(', ')}`}
        height={Math.max(120, lines.length * 40)}
      >
        <BarChart
          data={data}
          layout="vertical"
          margin={{ top: 0, right: 56, left: 0, bottom: 0 }}
          barCategoryGap="30%"
        >
          <XAxis type="number" hide />
          <YAxis
            type="category"
            dataKey="name"
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={150}
          />
          <Tooltip
            cursor={{ fill: 'var(--hover)' }}
            content={({ active, payload }) =>
              active && payload?.length ? (
                <TooltipBox
                  title={String((payload[0]!.payload as { name: string }).name)}
                  rows={[
                    {
                      label: 'this month',
                      color: 'var(--series-1)',
                      value: formatMoney(
                        String((payload[0]!.payload as { raw: string }).raw),
                        currency,
                      ),
                    },
                  ]}
                />
              ) : null
            }
          />
          <Bar
            dataKey="value"
            fill="var(--series-1)"
            radius={[0, 4, 4, 0]}
            maxBarSize={20}
            isAnimationActive={false}
          >
            <LabelList
              dataKey="value"
              position="right"
              formatter={(v: unknown) => formatCompact(Number(v))}
              fill="var(--ink-2)"
              fontSize={11}
            />
          </Bar>
        </BarChart>
      </ChartFrame>
      <TableView
        caption="Largest expenses"
        columns={['Account', 'Amount']}
        rows={lines.map((l) => [l.name, formatMoney(l.amount, currency)])}
      />
    </>
  );
}
