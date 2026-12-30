import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import {
  getRevenueOverTime,
  getRevenueSummary,
  hasAnalytics,
} from "./analyticsService";

const NOW = "2026-06-15T12:00:00.000Z";

// ─── Local fixtures ───

function addInstructor(name: string) {
  return testDb
    .insert(schema.users)
    .values({
      name,
      email: `${name.toLowerCase()}@example.com`,
      role: schema.UserRole.Instructor,
    })
    .returning()
    .get();
}

function addCourse(
  instructorId: number,
  slug: string,
  status = schema.CourseStatus.Published
) {
  return testDb
    .insert(schema.courses)
    .values({
      title: slug,
      slug,
      description: slug,
      salesCopy: slug,
      instructorId,
      categoryId: base.category.id,
      status,
    })
    .returning()
    .get();
}

function addPurchase(courseId: number, amountPaid: number, createdAt = NOW) {
  testDb
    .insert(schema.purchases)
    .values({
      userId: base.user.id,
      courseId,
      amountPaid,
      country: "US",
      createdAt,
    })
    .run();
}

describe("analyticsService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("getRevenueSummary", () => {
    it("counts only purchases of the given instructor's courses", () => {
      const other = addInstructor("Other");
      const second = addCourse(base.instructor.id, "second");
      const theirs = addCourse(other.id, "theirs");
      addPurchase(base.course.id, 10000);
      addPurchase(second.id, 5000);
      addPurchase(theirs.id, 700);

      expect(getRevenueSummary(base.instructor.id, "all").gross).toBe(15000);
      expect(getRevenueSummary(other.id, "all").gross).toBe(700);
    });

    it("spans every instructor when given null", () => {
      const theirs = addCourse(addInstructor("Other").id, "theirs");
      addPurchase(base.course.id, 10000);
      addPurchase(theirs.id, 700);

      expect(getRevenueSummary(null, "all").gross).toBe(10700);
    });

    it.each([
      // 20% of 4999 is 999.8, and of 4997 is 999.4
      { gross: 10000, fee: 2000, net: 8000 },
      { gross: 4999, fee: 1000, net: 3999 },
      { gross: 4997, fee: 999, net: 3998 },
      { gross: 1, fee: 0, net: 1 },
    ])("splits $gross cents into fee $fee and net $net", (expected) => {
      addPurchase(base.course.id, expected.gross);

      expect(getRevenueSummary(base.instructor.id, "all")).toEqual(expected);
    });

    it("takes the fee from the total, not from each sale", () => {
      // Rounded per sale this would be 1 + 1 + 1 = 3.
      addPurchase(base.course.id, 3);
      addPurchase(base.course.id, 3);
      addPurchase(base.course.id, 3);

      expect(getRevenueSummary(base.instructor.id, "all")).toEqual({
        gross: 9,
        fee: 2,
        net: 7,
      });
    });

    it("returns zeroes for an instructor with no data", () => {
      const empty = addInstructor("Empty");

      expect(getRevenueSummary(empty.id, "30d")).toEqual({
        gross: 0,
        fee: 0,
        net: 0,
      });
    });

    it.each([
      { range: "7d", gross: 1 },
      { range: "30d", gross: 11 },
      { range: "90d", gross: 111 },
      { range: "all", gross: 1111 },
    ] as const)("limits the $range range to its purchases", (expected) => {
      addPurchase(base.course.id, 1, "2026-06-12T12:00:00.000Z"); // 3 days ago
      addPurchase(base.course.id, 10, "2026-05-26T12:00:00.000Z"); // 20 days
      addPurchase(base.course.id, 100, "2026-04-16T12:00:00.000Z"); // 60 days
      addPurchase(base.course.id, 1000, "2025-06-15T12:00:00.000Z"); // a year

      expect(getRevenueSummary(base.instructor.id, expected.range).gross).toBe(
        expected.gross
      );
    });

    it.each([
      { range: "7d", cutoff: "2026-06-08T12:00:00.000Z" },
      { range: "30d", cutoff: "2026-05-16T12:00:00.000Z" },
      { range: "90d", cutoff: "2026-03-17T12:00:00.000Z" },
    ] as const)(
      "includes a $range purchase exactly on the cutoff but not one just before",
      ({ range, cutoff }) => {
        const justBefore = new Date(Date.parse(cutoff) - 1).toISOString();
        addPurchase(base.course.id, 600, cutoff);
        addPurchase(base.course.id, 50, justBefore);

        expect(getRevenueSummary(base.instructor.id, range).gross).toBe(600);
      }
    );
  });

  describe("getRevenueOverTime", () => {
    it("totals each day of a short range, with zeroes on quiet days", () => {
      addPurchase(base.course.id, 300, "2026-06-10T01:00:00.000Z");
      addPurchase(base.course.id, 200, "2026-06-10T23:00:00.000Z");
      addPurchase(base.course.id, 50, "2026-06-15T09:00:00.000Z");
      addPurchase(base.course.id, 999, "2026-06-01T09:00:00.000Z"); // too old

      expect(getRevenueOverTime(base.instructor.id, "7d")).toEqual({
        granularity: "day",
        points: [
          { period: "2026-06-08", gross: 0 },
          { period: "2026-06-09", gross: 0 },
          { period: "2026-06-10", gross: 500 },
          { period: "2026-06-11", gross: 0 },
          { period: "2026-06-12", gross: 0 },
          { period: "2026-06-13", gross: 0 },
          { period: "2026-06-14", gross: 0 },
          { period: "2026-06-15", gross: 50 },
        ],
      });
    });

    it("totals each month since the first sale for all time", () => {
      // The 31st: stepping by month from here must not skip a short month.
      vi.setSystemTime(new Date("2026-03-31T12:00:00.000Z"));
      addPurchase(base.course.id, 100, "2025-12-31T23:59:59.999Z");
      addPurchase(base.course.id, 20, "2026-01-01T00:00:00.000Z");
      addPurchase(base.course.id, 3, "2026-03-31T10:00:00.000Z");

      expect(getRevenueOverTime(base.instructor.id, "all")).toEqual({
        granularity: "month",
        points: [
          { period: "2025-12", gross: 100 },
          { period: "2026-01", gross: 20 },
          { period: "2026-02", gross: 0 },
          { period: "2026-03", gross: 3 },
        ],
      });
    });

    it("leaves out other instructors unless given null", () => {
      const theirs = addCourse(addInstructor("Other").id, "theirs");
      addPurchase(base.course.id, 100);
      addPurchase(theirs.id, 7);

      const today = (instructorId: number | null) =>
        getRevenueOverTime(instructorId, "7d").points.at(-1);

      expect(today(base.instructor.id)?.gross).toBe(100);
      expect(today(null)?.gross).toBe(107);
    });

    it.each(["7d", "30d", "90d", "all"] as const)(
      "has no points when nothing sold in the %s range",
      (range) => {
        const empty = addInstructor("Empty");

        expect(getRevenueOverTime(empty.id, range).points).toEqual([]);
      }
    );
  });

  describe("hasAnalytics", () => {
    it("is true for an instructor with a published course", () => {
      expect(hasAnalytics(base.instructor.id)).toBe(true);
      expect(hasAnalytics(null)).toBe(true);
    });

    it("is false with neither a published course nor any sales", () => {
      const drafting = addInstructor("Drafting");
      addCourse(drafting.id, "draft", schema.CourseStatus.Draft);
      const empty = addInstructor("Empty");
      addPurchase(base.course.id, 100); // someone else's sale

      expect(hasAnalytics(drafting.id)).toBe(false);
      expect(hasAnalytics(empty.id)).toBe(false);
    });

    it("stays true once every course that sold is archived", () => {
      const retired = addInstructor("Retired");
      const archived = addCourse(
        retired.id,
        "archived",
        schema.CourseStatus.Archived
      );
      addPurchase(archived.id, 100, "2024-01-01T00:00:00.000Z");

      expect(hasAnalytics(retired.id)).toBe(true);
    });
  });
});
