'use client';

/**
 * Baseline vs scenario cash balance (dataviz method):
 * - two entities in fixed categorical order: baseline = series 1, scenario = series 2;
 * - the scenario's 80% range is a low-opacity band in its own hue; the baseline is a dashed line
 *   (secondary encoding, so the pair never relies on colour alone);
 * - one y-axis fitted to the data, recessive threshold line, crosshair tooltip, table view.
 */
import type { ScenarioResult } from '@finsight/shared';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCompact, formatDate, formatMoney } from '@/lib/format';
import { Legend, TooltipBox } from './charts';
import { TableView } from './ui';

const AXIS_TICK = { fill: 'var(--ink-2)', fontSize: 11 };
const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-LK', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

export function ScenarioChart({
  result,
  currency,
  minCash,
}: {
  result: ScenarioResult;
  currency: string;
  minCash: number;
}) {
  const opening = Number(result.openingCash);
  const rows = [
    {
      date: result.asOf,
      base: opening,
      scen: opening,
      band: [opening, opening] as [number, number],
    },
    ...result.daily.map((d, i) => ({
      date: d.date,
      base: Number(result.baseline.daily[i]!.p50),
      scen: Number(d.p50),
      band: [Number(d.p10), Number(d.p90)] as [number, number],
    })),
  ];
  const showThreshold = minCash !== 0 || rows.some((r) => r.band[0] < 0);
  const values = rows.flatMap((r) => [r.base, ...r.band]);
  if (showThreshold) values.push(minCash);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1;

  return (
    <>
      <Legend
        items={[
          { label: 'Baseline (most likely)', color: 'var(--series-1)', swatch: 'dashed' },
          { label: 'Scenario (most likely)', color: 'var(--series-2)', swatch: 'line' },
          {
            label: 'Scenario 80% range',
            color: 'color-mix(in srgb, var(--series-2) 22%, transparent)',
          },
        ]}
      />
      <div
        role="img"
        aria-label={`Cash balance over ${result.daily.length} days: baseline compared with the scenario`}
        style={{ height: 300 }}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis
              dataKey="date"
              tickFormatter={shortDate}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={{ stroke: 'var(--axis)' }}
              minTickGap={40}
            />
            <YAxis
              domain={[lo - pad, hi + pad]}
              allowDataOverflow
              tickFormatter={(v: number) => formatCompact(v)}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={52}
            />
            {showThreshold && (
              <ReferenceLine
                y={minCash}
                stroke="var(--ink-2)"
                strokeDasharray="4 4"
                label={{
                  value: minCash ? `Minimum ${formatCompact(minCash)}` : 'Zero',
                  position: 'insideBottomLeft',
                  fill: 'var(--ink-2)',
                  fontSize: 11,
                }}
              />
            )}
            <Tooltip
              cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }}
              content={({ active, payload }) => {
                const r = active
                  ? (payload?.[0]?.payload as (typeof rows)[number] | undefined)
                  : undefined;
                if (!r) return null;
                return (
                  <TooltipBox
                    title={formatDate(r.date)}
                    rows={[
                      {
                        label: 'scenario',
                        color: 'var(--series-2)',
                        value: formatMoney(r.scen.toFixed(2), currency),
                      },
                      {
                        label: 'baseline',
                        color: 'var(--series-1)',
                        value: formatMoney(r.base.toFixed(2), currency),
                      },
                      {
                        label: 'difference',
                        color: 'transparent',
                        value: formatMoney((r.scen - r.base).toFixed(2), currency),
                      },
                    ]}
                  />
                );
              }}
            />
            <Area
              dataKey="band"
              stroke="none"
              fill="var(--series-2)"
              fillOpacity={0.16}
              isAnimationActive={false}
              activeDot={false}
            />
            <Line
              dataKey="base"
              stroke="var(--series-1)"
              strokeWidth={2}
              strokeDasharray="6 4"
              dot={false}
              isAnimationActive={false}
              activeDot={{
                r: 4,
                fill: 'var(--series-1)',
                stroke: 'var(--surface)',
                strokeWidth: 2,
              }}
            />
            <Line
              dataKey="scen"
              stroke="var(--series-2)"
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
              activeDot={{
                r: 4,
                fill: 'var(--series-2)',
                stroke: 'var(--surface)',
                strokeWidth: 2,
              }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <TableView
        caption="Baseline and scenario cash balance by day"
        columns={['Date', 'Baseline', 'Scenario', 'Difference', 'Scenario low (P10)']}
        rows={result.daily.map((d, i) => {
          const b = result.baseline.daily[i]!;
          return [
            formatDate(d.date),
            formatMoney(b.p50, currency),
            formatMoney(d.p50, currency),
            formatMoney((Number(d.p50) - Number(b.p50)).toFixed(2), currency),
            formatMoney(d.p10, currency),
          ];
        })}
      />
    </>
  );
}
