"use client";

import { useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { GRID } from "@/components/charts/mono";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { formatCredits, formatCreditsShort, kindColor } from "@/lib/credit-kinds";

// The last seven, thirty or ninety days of credits, a bar per day stacked
// by kind. The days shown are reported upwards so the table beneath shows the same ones.

export type TimelineDay = { day: number; kinds: Record<string, number> };
export type Window = { startAt: number; endAt: number };
export type Span = 7 | 30 | 90;

const DAY = 24 * 60 * 60 * 1000;
const SPANS: Span[] = [7, 30, 90];

const shortDate = (ms: number) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(ms));
const longDate = (ms: number) =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" }).format(new Date(ms));

type Row = { day: number; total: number } & Record<string, number>;

export function UsageChart({
  days,
  kinds,
  onWindow,
  className,
}: {
  /** Ninety days, oldest first. */
  days: TimelineDay[];
  /** Every kind seen in them, biggest first. */
  kinds: string[];
  onWindow: (window: Window) => void;
  className?: string;
}) {
  const [span, setSpan] = useState<Span>(30);

  const rows = useMemo<Row[]>(
    () =>
      days.slice(-span).map((d) => {
        const row: Row = { day: d.day, total: 0 };
        for (const kind of kinds) {
          row[kind] = d.kinds[kind] ?? 0;
          row.total += row[kind];
        }
        return row;
      }),
    [days, kinds, span],
  );
  const total = useMemo(() => rows.reduce((sum, r) => sum + r.total, 0), [rows]);
  const byKind = useMemo(
    () => kinds.map((kind) => ({ kind, credits: rows.reduce((sum, r) => sum + r[kind], 0) })).filter((k) => k.credits > 0),
    [kinds, rows],
  );
  const config = useMemo(
    () => Object.fromEntries(kinds.map((kind) => [kind, { label: kind, color: kindColor(kind) }])) satisfies ChartConfig,
    [kinds],
  );

  useEffect(() => {
    if (rows.length === 0) return;
    onWindow({ startAt: rows[0].day, endAt: rows[rows.length - 1].day + DAY });
    // onWindow is a setter; the days shown are what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  // A day's stack is rounded at its ends, whichever kinds they are.
  const topKind = (row: Row) => [...kinds].reverse().find((k) => row[k] > 0);
  const bottomKind = (row: Row) => kinds.find((k) => row[k] > 0);

  return (
    <section className={cn("rounded-xl border border-casuro-dark/10 bg-background p-5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* The answer the page opens with: what was spent in the days shown. */}
        <div>
          <div className="text-[13px] leading-5 text-casuro-dark/55">Credits used</div>
          <div className="mt-0.5 text-[26px] leading-8 font-medium tracking-[-0.02em] text-casuro-dark tabular-nums">{formatCredits(total)}</div>
        </div>
        <Tabs value={String(span)} onValueChange={(v) => setSpan(Number(v) as Span)}>
          <TabsList className="h-auto rounded-lg bg-casuro-muted p-0.5">
            {SPANS.map((s) => (
              <TabsTrigger key={s} value={String(s)} className="rounded-md bg-transparent px-2.5 py-1 text-[13px] font-medium text-casuro-dark hover:bg-casuro-dark/10 data-[state=active]:bg-casuro-dark data-[state=active]:text-casuro-dark-foreground">
                {s} days
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {byKind.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
          {byKind.map((k) => (
            <span key={k.kind} className="flex items-center gap-1.5 tabular-nums">
              <span className="size-2 shrink-0 rounded-[2px]" style={{ backgroundColor: kindColor(k.kind) }} />
              <span className="text-casuro-dark">{k.kind}</span>
              <span className="font-medium text-casuro-dark">{formatCredits(k.credits)}</span>
              <span className="text-muted-foreground">{Math.round((k.credits / total) * 100)}%</span>
            </span>
          ))}
        </div>
      )}

      <ChartContainer config={config} className="mt-3 aspect-auto h-[300px] w-full">
        <BarChart accessibilityLayer={false} data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="22%">
          <CartesianGrid vertical={false} strokeDasharray="2 2" stroke={GRID} />
          <XAxis
            dataKey="day"
            axisLine={false}
            tickLine={false}
            tickMargin={10}
            minTickGap={32}
            interval="preserveStartEnd"
            tickFormatter={(v: number) => shortDate(v)}
          />
          <YAxis width={36} axisLine={false} tickLine={false} tickCount={4} allowDecimals={false} tickFormatter={(v: number) => formatCreditsShort(v)} />
          <ChartTooltip
            cursor={{ className: "fill-casuro-dark/[0.04]", stroke: "none" }}
            content={({ active, payload }) => (
              <ChartTooltipContent
                active={active}
                payload={payload?.filter((p) => Number(p.value) > 0)}
                labelFormatter={(_, payload) => longDate((payload?.[0]?.payload as Row | undefined)?.day ?? 0)}
                formatter={(value, name) => (
                  <>
                    <span className="text-muted-foreground">{String(name)}</span>
                    <span className="ml-auto font-mono font-medium tabular-nums text-foreground">{formatCredits(Number(value))}</span>
                  </>
                )}
              />
            )}
          />
          {kinds.map((kind) => (
            <Bar
              key={kind}
              dataKey={kind}
              name={kind}
              stackId="credits"
              fill={`var(--color-${kind})`}
              maxBarSize={48}
              isAnimationActive={false}
              shape={(props: unknown) => {
                const p = props as SegmentProps;
                return <Segment {...p} top={topKind(p.payload) === kind} bottom={bottomKind(p.payload) === kind} />;
              }}
            />
          ))}
        </BarChart>
      </ChartContainer>
    </section>
  );
}

type SegmentProps = { x: number; y: number; width: number; height: number; fill: string; payload: Row };

/** One kind's slice of a day's bar, with the stack's ends rounded. */
function Segment({ x, y, width, height, fill, top, bottom }: SegmentProps & { top: boolean; bottom: boolean }) {
  if (!(height > 0) || !(width > 0)) return null;
  const r = Math.min(6, width / 2);
  const t = top ? Math.min(r, height) : 0;
  const b = bottom ? Math.min(r, height - t) : 0;
  const d = [
    `M${x},${y + t}`,
    `Q${x},${y} ${x + t},${y}`,
    `H${x + width - t}`,
    `Q${x + width},${y} ${x + width},${y + t}`,
    `V${y + height - b}`,
    `Q${x + width},${y + height} ${x + width - b},${y + height}`,
    `H${x + b}`,
    `Q${x},${y + height} ${x},${y + height - b}`,
    "Z",
  ].join(" ");
  return <path d={d} fill={fill} />;
}
