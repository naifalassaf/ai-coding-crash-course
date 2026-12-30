import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  sum,
} from "drizzle-orm";
import { db } from "~/db";
import {
  CourseStatus,
  LessonProgressStatus,
  coupons,
  courseRatings,
  courses,
  enrollments,
  lessonProgress,
  lessons,
  modules,
  purchases,
  users,
} from "~/db/schema";
import {
  PLATFORM_FEE_PERCENT,
  type AnalyticsRange,
  type RevenueGranularity,
} from "~/lib/analytics";
import { getUnansweredQuestions } from "./commentService";
import { getCourseRatingSummaries } from "./courseRatingService";

// ─── Analytics Service ───
// Aggregate queries behind the instructor analytics page.
// Uses positional parameters (project convention).
//
// An instructorId of null spans every instructor (admins). Ranges are passed as
// tokens: the cutoff is worked out here, so date boundaries stay under test.

// How much of an ISO timestamp identifies its period: "2026-06-15" or "2026-06".
const PERIOD_LENGTH: Record<RevenueGranularity, number> = { day: 10, month: 7 };

const TOP_BUYERS_LIMIT = 10;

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

/** The instructor's rows whose date falls in the range. Needs courses joined. */
function scopeTo(
  instructorId: number | null,
  range: AnalyticsRange,
  date: typeof purchases.createdAt | typeof enrollments.enrolledAt
) {
  const cutoff = resolveCutoff(range);
  return and(
    taughtBy(instructorId),
    cutoff === null ? undefined : gte(date, cutoff)
  );
}

/**
 * Seats per team purchase, one row each. A seat is a coupon. Join this rather
 * than coupons itself when summing purchases, or each seat repeats the amount.
 */
function seatsByPurchase() {
  return db
    .select({
      purchaseId: coupons.purchaseId,
      seats: count().as("seats"),
      redeemed: count(coupons.redeemedByUserId).as("redeemed"),
    })
    .from(coupons)
    .groupBy(coupons.purchaseId)
    .as("purchase_seats");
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
    .where(scopeTo(instructorId, range, purchases.createdAt))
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
    .where(scopeTo(instructorId, range, purchases.createdAt))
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

/**
 * Distinct buyers and distinct enrolled students. They differ because a team
 * purchase is one buyer, while everyone redeeming a seat is a student who never
 * bought. Buyers are dated by purchase, students by enrollment.
 */
export function getAudienceCounts(
  instructorId: number | null,
  range: AnalyticsRange
) {
  const bought = db
    .select({ count: countDistinct(purchases.userId) })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(scopeTo(instructorId, range, purchases.createdAt))
    .get();

  const enrolled = db
    .select({ count: countDistinct(enrollments.userId) })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(scopeTo(instructorId, range, enrollments.enrolledAt))
    .get();

  return { buyers: bought?.count ?? 0, students: enrolled?.count ?? 0 };
}

/**
 * The 10 biggest buyers by spend in the range, whether or not they enrolled.
 * Seats are those bought in the range; teamSeats is 0 for non-team buyers.
 */
export function getTopBuyers(
  instructorId: number | null,
  range: AnalyticsRange
) {
  const seats = seatsByPurchase();
  const spent = sum(purchases.amountPaid).mapWith(Number);

  return db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      spent,
      teamSeats: sql<number>`coalesce(sum(${seats.seats}), 0)`,
      unredeemedSeats: sql<number>`coalesce(sum(${seats.seats} - ${seats.redeemed}), 0)`,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .innerJoin(users, eq(purchases.userId, users.id))
    .leftJoin(seats, eq(seats.purchaseId, purchases.id))
    .where(scopeTo(instructorId, range, purchases.createdAt))
    .groupBy(users.id)
    .orderBy(desc(spent), asc(users.id))
    .limit(TOP_BUYERS_LIMIT)
    .all();
}

/** Team seats nobody has redeemed yet, whenever they were bought. */
export function getUnredeemedSeatCount(instructorId: number | null): number {
  const row = db
    .select({ count: count() })
    .from(coupons)
    .innerJoin(courses, eq(coupons.courseId, courses.id))
    .where(and(taughtBy(instructorId), isNull(coupons.redeemedByUserId)))
    .get();

  return row?.count ?? 0;
}

/**
 * What each enrolled student brought in, in cents: their own purchases, plus an
 * equal share of the team purchase behind every seat they redeemed. Dated by
 * purchase. Unredeemed seats belong to no student, so this can total less than
 * gross revenue.
 */
export function getRevenueByStudent(
  instructorId: number | null,
  range: AnalyticsRange
) {
  const seats = seatsByPurchase();
  // One row per seat for a team purchase, or one for the buyer otherwise. An
  // unredeemed seat has no student and drops out of the join to users.
  const studentId = sql`case when ${coupons.id} is null then ${purchases.userId} else ${coupons.redeemedByUserId} end`;
  const revenue = sql<number>`cast(round(sum(${purchases.amountPaid} * 1.0 / coalesce(${seats.seats}, 1))) as integer)`;

  return db
    .select({ userId: users.id, name: users.name, revenue })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .leftJoin(coupons, eq(coupons.purchaseId, purchases.id))
    .leftJoin(seats, eq(seats.purchaseId, purchases.id))
    .innerJoin(users, eq(users.id, studentId))
    .where(
      and(
        scopeTo(instructorId, range, purchases.createdAt),
        exists(
          db
            .select({ id: enrollments.id })
            .from(enrollments)
            .where(
              and(
                eq(enrollments.userId, users.id),
                eq(enrollments.courseId, purchases.courseId)
              )
            )
        )
      )
    )
    .groupBy(users.id)
    .orderBy(desc(revenue), asc(users.id))
    .all();
}

/** Counted from the questions queue itself, so the two can't disagree. */
export function getUnansweredQuestionCount(
  instructorId: number | null
): number {
  return getUnansweredQuestions(instructorId).length;
}

/** Current average and number of ratings for each course that has any. */
export function getCourseRatings(instructorId: number | null) {
  const rated = db
    .selectDistinct({ courseId: courses.id, title: courses.title })
    .from(courses)
    .innerJoin(courseRatings, eq(courseRatings.courseId, courses.id))
    .where(taughtBy(instructorId))
    .orderBy(asc(courses.title), asc(courses.id))
    .all();

  const summaries = getCourseRatingSummaries(
    rated.map(({ courseId }) => courseId)
  );
  return rated.map((course) => ({
    ...course,
    ...summaries.get(course.courseId)!,
  }));
}

function countStudents(courseId: number): number {
  const row = db
    .select({ count: countDistinct(enrollments.userId) })
    .from(enrollments)
    .where(eq(enrollments.courseId, courseId))
    .get();

  return row?.count ?? 0;
}

/**
 * How many enrolled students reached at least each lesson, by module, in course
 * order. In-progress counts as reached, and so does a skipped lesson with a
 * later one reached, so the numbers only ever descend. A drop is measured from
 * the step before, or from everyone enrolled for the first lesson. Percentages
 * are of enrolled students. All time: progress has no start date to filter by.
 */
export function getLessonFunnel(courseId: number) {
  const ranked = db
    .select({
      lessonId: lessons.id,
      rank: sql<number>`row_number() over (order by ${modules.position}, ${modules.id}, ${lessons.position}, ${lessons.id})`.as(
        "rank"
      ),
    })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .as("ranked");

  const steps = db
    .select({
      rank: ranked.rank,
      lessonId: lessons.id,
      title: lessons.title,
      moduleId: modules.id,
      moduleTitle: modules.title,
    })
    .from(ranked)
    .innerJoin(lessons, eq(lessons.id, ranked.lessonId))
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .orderBy(sql`${ranked.rank}`)
    .all();

  // One row per student who reached anything: the furthest lesson they got to.
  const furthest = db
    .select({
      userId: enrollments.userId,
      rank: sql<number>`max(${ranked.rank})`.as("furthest_rank"),
    })
    .from(enrollments)
    .innerJoin(lessonProgress, eq(lessonProgress.userId, enrollments.userId))
    .innerJoin(ranked, eq(ranked.lessonId, lessonProgress.lessonId))
    .where(
      and(
        eq(enrollments.courseId, courseId),
        inArray(lessonProgress.status, [
          LessonProgressStatus.InProgress,
          LessonProgressStatus.Completed,
        ])
      )
    )
    .groupBy(enrollments.userId)
    .as("furthest");

  const stopped = db
    .select({ rank: furthest.rank, students: count() })
    .from(furthest)
    .groupBy(sql`${furthest.rank}`)
    .all();
  const stoppedAt = new Map(stopped.map((row) => [row.rank, row.students]));

  const students = countStudents(courseId);
  const percentOfStudents = (reached: number) =>
    students === 0 ? 0 : Math.round((reached / students) * 100);

  type Step = {
    id: number;
    title: string;
    reached: number;
    dropped: number;
    percent: number;
  };
  const funnel: (Step & { lessons: Step[] })[] = [];

  let previous = students;
  let reached = stopped.reduce((total, row) => total + row.students, 0);
  for (const step of steps) {
    const dropped = previous - reached;
    const counts = { reached, dropped, percent: percentOfStudents(reached) };

    if (funnel.at(-1)?.id !== step.moduleId) {
      funnel.push({
        id: step.moduleId,
        title: step.moduleTitle,
        ...counts,
        dropped: 0,
        lessons: [],
      });
    }
    const module = funnel.at(-1)!;
    module.dropped += dropped;
    module.lessons.push({ id: step.lessonId, title: step.title, ...counts });

    previous = reached;
    reached -= stoppedAt.get(step.rank) ?? 0;
  }

  return funnel;
}

/**
 * Average progress across everyone enrolled, as a whole percentage, and how
 * many of them finished. Progress is completed lessons over total lessons, not
 * weighted by duration. Finished means every current lesson is completed:
 * enrollments.completedAt is never set by the app, so it can't be used. All
 * time, like the funnel.
 */
export function getCourseCompletion(courseId: number) {
  const students = countStudents(courseId);
  const lessonCount =
    db
      .select({ count: count() })
      .from(lessons)
      .innerJoin(modules, eq(lessons.moduleId, modules.id))
      .where(eq(modules.courseId, courseId))
      .get()?.count ?? 0;

  // One row per student with anything completed; the rest are at zero.
  const completedByStudent = db
    .select({ completed: countDistinct(lessonProgress.lessonId) })
    .from(enrollments)
    .innerJoin(lessonProgress, eq(lessonProgress.userId, enrollments.userId))
    .innerJoin(lessons, eq(lessons.id, lessonProgress.lessonId))
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .where(
      and(
        eq(enrollments.courseId, courseId),
        eq(modules.courseId, courseId),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    )
    .groupBy(enrollments.userId)
    .all();

  const completed = completedByStudent.reduce(
    (total, row) => total + row.completed,
    0
  );
  const possible = students * lessonCount;

  return {
    students,
    lessons: lessonCount,
    averageProgress:
      possible === 0 ? 0 : Math.round((completed / possible) * 100),
    finished: completedByStudent.filter((row) => row.completed === lessonCount)
      .length,
  };
}

/** Every course the instructor owns, whatever its status, for the picker. */
export function getCourseOptions(instructorId: number | null) {
  return db
    .select({ id: courses.id, title: courses.title, status: courses.status })
    .from(courses)
    .where(taughtBy(instructorId))
    .orderBy(asc(courses.title), asc(courses.id))
    .all();
}
