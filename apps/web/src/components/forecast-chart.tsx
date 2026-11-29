'use client';

/**
 * Cash forecast chart, following the dataviz method:
 * - one entity (cash balance) in series slot 1: actual = solid 2px line, forecast median = dashed 2px line,
 *   the 80% range (P10-P90) = a low-opacity band of the same hue, so uncertainty reads as "fuzz around the line";
 * - the minimum-cash threshold is a recessive dashed reference line in the axis ink, labelled in text;
 * - one y-axis, hairline grid, crosshair tooltip (values lead), table view below.
 */
import type { StoredForecast } from '@finsight/shared';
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

interface Row {
  date: string;
  actual?: number;
  p50?: number;
  band?: [number, number];
  p10?: string;
  p90?: string;
  p50s?: string;
  actuals?: string;
}

const AXIS_TICK = { fill: 'var(--ink-2)', fontSize: 11 };
const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-LK', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });

export function ForecastChart({
  forecast,
  currency,
  minCash,
}: {
  forecast: StoredForecast;
  currency: string;
  minCash: number;
}) {
  const { result } = forecast;
  const rows: Row[] = forecast.history.map((h) => ({
    date: h.date,
    actual: Number(h.balance),
    actuals: h.balance,
  }));
  // The forecast starts from today's balance so the two lines meet.
  const opening = Number(forecast.openingCash);
  const last = rows.at(-1);
  if (last) {
    last.p50 = opening;
    last.band = [opening, opening];
  }
  for (const d of result.daily) {
    rows.push({
      date: d.date,
      p50: Number(d.p50),
      band: [Number(d.p10), Number(d.p90)],
      p10: d.p10,
      p90: d.p90,
      p50s: d.p50,
    });
  }

  // A balance line needs no zero baseline: fit the axis to the data (and the threshold when it is shown).
  const showThreshold = minCash !== 0 || result.daily.some((d) => Number(d.p10) < 0);
  const values = rows
    .flatMap((r) => [r.actual, ...(r.band ?? [])])
    .filter((v): v is number => v !== undefined);
  if (showThreshold) values.push(minCash);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1;
  const domain: [number, number] = [lo - pad, hi + pad];

  return (
    <>
      <Legend
        items={[
          { label: 'Actual cash', color: 'var(--series-1)', swatch: 'line' },
          { label: 'Forecast (most likely)', color: 'var(--series-1)', swatch: 'dashed' },
          { label: '80% range', color: 'color-mix(in srgb, var(--series-1) 22%, transparent)' },
        ]}
      />
      <div
        role="img"
        aria-label={`Cash balance: last ${forecast.history.length} days and ${result.daily.length}-day forecast with an 80% range`}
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
              domain={domain}
              allowDataOverflow
              tickFormatter={(v: number) => formatCompact(v)}
              tick={AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={52}
            />
            <ReferenceLine
              x={forecast.asOf}
              stroke="var(--axis)"
              label={{
                value: 'Today',
                position: 'insideTopLeft',
                fill: 'var(--ink-2)',
                fontSize: 11,
              }}
            />
            {showThreshold ? (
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
            ) : null}
            <Tooltip
              cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }}
              content={({ active, payload }) => {
                const r = active ? (payload?.[0]?.payload as Row | undefined) : undefined;
                if (!r) return null;
                return (
                  <TooltipBox
                    title={formatDate(r.date)}
                    rows={
                      r.actuals !== undefined
                        ? [
                            {
                              label: 'actual',
                              color: 'var(--series-1)',
                              value: formatMoney(r.actuals, currency),
                            },
                          ]
                        : [
                            {
                              label: 'most likely',
                              color: 'var(--series-1)',
                              value: formatMoney(r.p50s!, currency),
                            },
                            {
                              label: 'low (P10)',
                              color: 'transparent',
                              value: formatMoney(r.p10!, currency),
                            },
                            {
                              label: 'high (P90)',
                              color: 'transparent',
                              value: formatMoney(r.p90!, currency),
                            },
                          ]
                    }
                  />
                );
              }}
            />
            <Area
              dataKey="band"
              stroke="none"
              fill="var(--series-1)"
              fillOpacity={0.16}
              isAnimationActive={false}
              activeDot={false}
            />
            <Line
              dataKey="actual"
              stroke="var(--series-1)"
              strokeWidth={2}
              dot={false}
              strokeLinecap="round"
              isAnimationActive={false}
              activeDot={{
                r: 4,
                fill: 'var(--series-1)',
                stroke: 'var(--surface)',
                strokeWidth: 2,
              }}
            />
            <Line
              dataKey="p50"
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
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <TableView
        caption="Daily cash forecast"
        columns={['Date', 'Low (P10)', 'Most likely', 'High (P90)', 'Known flows']}
        rows={result.daily.map((d) => [
          formatDate(d.date),
          formatMoney(d.p10, currency),
          formatMoney(d.p50, currency),
          formatMoney(d.p90, currency),
          formatMoney(d.known, currency),
        ])}
      />
    </>
  );
}
