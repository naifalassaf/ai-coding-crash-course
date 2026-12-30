import { and, eq, gte, isNotNull, or, sql, sum } from "drizzle-orm";
import { db } from "~/db";
import { CourseStatus, courses, purchases } from "~/db/schema";
import {
  PLATFORM_FEE_PERCENT,
  type AnalyticsRange,
  type RevenueGranularity,
} from "~/lib/analytics";

// ─── Analytics Service ───
// Aggregate queries behind the instructor analytics page.
// Uses positional parameters (project convention).
//
// An instructorId of null spans every instructor (admins). Ranges are passed as
// tokens: the cutoff is worked out here, so date boundaries stay under test.

// How much of an ISO timestamp identifies its period: "2026-06-15" or "2026-06".
const PERIOD_LENGTH: Record<RevenueGranularity, number> = { day: 10, month: 7 };

const DAY_MS = 86_400_000;

const RANGE_DAYS: Record<Exclude<AnalyticsRange, "all">, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

/**
 * The earliest timestamp a range includes, or null for all time. The window
 * rolls back from this instant, and a row exactly on the cutoff is included.
 */
function resolveCutoff(range: AnalyticsRange): string | null {
  if (range === "all") return null;
  return new Date(Date.now() - RANGE_DAYS[range] * DAY_MS).toISOString();
}

/** Every "YYYY-MM-DD" (or "YYYY-MM") from one period to another, inclusive. */
function listPeriods(
  from: string,
  to: string,
  granularity: RevenueGranularity
): string[] {
  const periods: string[] = [];
  const cursor = new Date(granularity === "day" ? from : `${from}-01`);

  while (true) {
    const period = cursor.toISOString().slice(0, PERIOD_LENGTH[granularity]);
    if (period > to) return periods;
    periods.push(period);

    if (granularity === "day") {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    } else {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
  }
}

function taughtBy(instructorId: number | null) {
  return instructorId === null
    ? undefined
    : eq(courses.instructorId, instructorId);
}

function purchaseScope(instructorId: number | null, range: AnalyticsRange) {
  const cutoff = resolveCutoff(range);
  return and(
    taughtBy(instructorId),
    cutoff === null ? undefined : gte(purchases.createdAt, cutoff)
  );
}

/**
 * Whether there is anything to show: a published course, or a sale at any time.
 * Sales count on their own so archiving every course doesn't hide past revenue.
 */
export function hasAnalytics(instructorId: number | null): boolean {
  const course = db
    .select({ id: courses.id })
    .from(courses)
    .leftJoin(purchases, eq(purchases.courseId, courses.id))
    .where(
      and(
        taughtBy(instructorId),
        or(eq(courses.status, CourseStatus.Published), isNotNull(purchases.id))
      )
    )
    .limit(1)
    .get();

  return course !== undefined;
}

/**
 * Gross sales split into the platform's fee and the instructor's net, in cents.
 * Net is what remains after the rounded fee, so the two always add up to gross.
 */
export function getRevenueSummary(
  instructorId: number | null,
  range: AnalyticsRange
) {
  const row = db
    .select({ gross: sum(purchases.amountPaid).mapWith(Number) })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(purchaseScope(instructorId, range))
    .get();

  const gross = row?.gross ?? 0;
  const fee = Math.round((gross * PLATFORM_FEE_PERCENT) / 100);
  return { gross, fee, net: gross - fee };
}

/**
 * Gross revenue per UTC day, or per UTC month for all time. Periods without
 * sales are present as zeroes, so gaps show up on a chart. No points at all
 * means nothing sold in the range.
 */
export function getRevenueOverTime(
  instructorId: number | null,
  range: AnalyticsRange
) {
  const granularity: RevenueGranularity = range === "all" ? "month" : "day";
  const length = PERIOD_LENGTH[granularity];
  const period = sql<string>`substr(${purchases.createdAt}, 1, ${sql.raw(String(length))})`;

  const rows = db
    .select({ period, gross: sum(purchases.amountPaid).mapWith(Number) })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(purchaseScope(instructorId, range))
    .groupBy(period)
    .orderBy(period)
    .all();

  if (rows.length === 0) return { granularity, points: [] };

  const grossByPeriod = new Map(rows.map((row) => [row.period, row.gross]));
  const from = resolveCutoff(range)?.slice(0, length) ?? rows[0].period;
  const to = new Date().toISOString().slice(0, length);

  return {
    granularity,
    points: listPeriods(from, to, granularity).map((period) => ({
      period,
      gross: grossByPeriod.get(period) ?? 0,
    })),
  };
}
