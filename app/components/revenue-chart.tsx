import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "~/components/ui/chart";
import type { RevenueGranularity } from "~/lib/analytics";
import { formatMoney } from "~/lib/utils";

const chartConfig = {
  gross: { label: "Gross revenue", color: "var(--chart-1)" },
} satisfies ChartConfig;

interface RevenueChartProps {
  granularity: RevenueGranularity;
  points: { period: string; gross: number }[];
}

/** Periods are UTC, so they are labelled in UTC whatever the viewer's zone. */
function formatPeriod(period: string, granularity: RevenueGranularity): string {
  return new Date(period).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    ...(granularity === "day" ? { day: "numeric" } : { year: "numeric" }),
  });
}

export function RevenueChart({ granularity, points }: RevenueChartProps) {
  return (
    <ChartContainer
      config={chartConfig}
      className="aspect-auto h-72 w-full"
      role="group"
      aria-label={`Gross revenue per ${granularity}`}
    >
      <BarChart data={points} accessibilityLayer>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="period"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={24}
          tickFormatter={(period: string) => formatPeriod(period, granularity)}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={72}
          tickFormatter={(cents: number) => formatMoney(cents)}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) =>
                formatPeriod(payload[0].payload.period, granularity)
              }
              formatter={(cents) => (
                <div className="flex flex-1 justify-between gap-4">
                  <span className="text-muted-foreground">
                    {chartConfig.gross.label}
                  </span>
                  <span className="font-medium tabular-nums">
                    {formatMoney(Number(cents))}
                  </span>
                </div>
              )}
            />
          }
        />
        <Bar
          dataKey="gross"
          fill="var(--color-gross)"
          radius={[4, 4, 0, 0]}
          maxBarSize={24}
        />
      </BarChart>
    </ChartContainer>
  );
}
