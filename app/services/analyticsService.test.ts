import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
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
  getAudienceCounts,
  getCourseCompletion,
  getCourseOptions,
  getCourseRatings,
  getLessonFunnel,
  getRevenueByStudent,
  getRevenueOverTime,
  getRevenueSummary,
  getTopBuyers,
  getUnansweredQuestionCount,
  getUnredeemedSeatCount,
  hasAnalytics,
} from "./analyticsService";
import { getUnansweredQuestions } from "./commentService";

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

function addStudent(name: string) {
  return testDb
    .insert(schema.users)
    .values({
      name,
      email: `${name.toLowerCase()}@example.com`,
      role: schema.UserRole.Student,
    })
    .returning()
    .get();
}

function addPurchase(
  courseId: number,
  amountPaid: number,
  createdAt = NOW,
  userId = base.user.id
) {
  return testDb
    .insert(schema.purchases)
    .values({ userId, courseId, amountPaid, country: "US", createdAt })
    .returning()
    .get();
}

function enroll(userId: number, courseId: number, enrolledAt = NOW) {
  testDb
    .insert(schema.enrollments)
    .values({ userId, courseId, enrolledAt })
    .run();
}

/** One purchase of several seats, the first of them redeemed by `redeemers`. */
function addTeamPurchase(
  buyerId: number,
  courseId: number,
  amountPaid: number,
  seats: number,
  redeemers: number[] = [],
  createdAt = NOW
) {
  const purchase = addPurchase(courseId, amountPaid, createdAt, buyerId);
  const team = testDb.insert(schema.teams).values({}).returning().get();

  for (let seat = 0; seat < seats; seat++) {
    const redeemer = redeemers[seat] ?? null;
    testDb
      .insert(schema.coupons)
      .values({
        teamId: team.id,
        courseId,
        code: `${purchase.id}-${seat}`,
        purchaseId: purchase.id,
        redeemedByUserId: redeemer,
        redeemedAt: redeemer === null ? null : createdAt,
        createdAt,
      })
      .run();
    if (redeemer !== null) enroll(redeemer, courseId, createdAt);
  }
}

function rate(userId: number, courseId: number, rating: number) {
  testDb
    .insert(schema.courseRatings)
    .values({ userId, courseId, rating })
    .run();
}

function addLesson(courseId: number) {
  const module = testDb
    .insert(schema.modules)
    .values({ courseId, title: "Module", position: 1 })
    .returning()
    .get();
  return testDb
    .insert(schema.lessons)
    .values({ moduleId: module.id, title: "Lesson", position: 1 })
    .returning()
    .get();
}

function comment(
  userId: number,
  lessonId: number,
  parentId: number | null = null
) {
  return testDb
    .insert(schema.comments)
    .values({ userId, lessonId, parentId, body: "Text" })
    .returning()
    .get();
}

/** Adds a module of titled lessons, returning the lesson ids in course order. */
function addModule(
  courseId: number,
  title: string,
  position: number,
  lessonTitles: string[]
) {
  const module = testDb
    .insert(schema.modules)
    .values({ courseId, title, position })
    .returning()
    .get();
  return lessonTitles.map(
    (lessonTitle, index) =>
      testDb
        .insert(schema.lessons)
        .values({
          moduleId: module.id,
          title: lessonTitle,
          position: index + 1,
        })
        .returning()
        .get().id
  );
}

function setProgress(
  userId: number,
  lessonIds: number[],
  status = schema.LessonProgressStatus.Completed
) {
  for (const lessonId of lessonIds) {
    testDb
      .insert(schema.lessonProgress)
      .values({ userId, lessonId, status })
      .run();
  }
}

/** Enrolls a new student who has completed the given lessons. */
function addLearner(name: string, courseId: number, completed: number[] = []) {
  const student = addStudent(name);
  enroll(student.id, courseId);
  setProgress(student.id, completed);
  return student;
}

/** The funnel's lessons as [title, reached, dropped], module grouping removed. */
function funnelSteps(courseId: number) {
  return getLessonFunnel(courseId).flatMap((module) =>
    module.lessons.map((l) => [l.title, l.reached, l.dropped])
  );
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

  describe("getAudienceCounts", () => {
    it("counts a team purchase as one buyer and each redeemer as a student", () => {
      const manager = addStudent("Manager");
      const ann = addStudent("Ann");
      const bob = addStudent("Bob");
      addTeamPurchase(manager.id, base.course.id, 50000, 5, [ann.id, bob.id]);

      expect(getAudienceCounts(base.instructor.id, "all")).toEqual({
        buyers: 1,
        students: 2,
      });
    });

    it("counts someone with several courses once", () => {
      const second = addCourse(base.instructor.id, "second");
      for (const course of [base.course, second]) {
        addPurchase(course.id, 100);
        enroll(base.user.id, course.id);
      }

      expect(getAudienceCounts(base.instructor.id, "all")).toEqual({
        buyers: 1,
        students: 1,
      });
    });

    it("limits buyers by purchase date and students by enrollment date", () => {
      const ann = addStudent("Ann");
      const cutoff = "2026-06-08T12:00:00.000Z";
      const justBefore = "2026-06-08T11:59:59.999Z";
      addPurchase(base.course.id, 100, justBefore);
      enroll(base.user.id, base.course.id, cutoff);
      enroll(ann.id, base.course.id, justBefore);

      expect(getAudienceCounts(base.instructor.id, "7d")).toEqual({
        buyers: 0,
        students: 1,
      });
    });

    it("leaves out other instructors unless given null", () => {
      const theirs = addCourse(addInstructor("Other").id, "theirs");
      const ann = addStudent("Ann");
      addPurchase(base.course.id, 100);
      enroll(base.user.id, base.course.id);
      addPurchase(theirs.id, 100, NOW, ann.id);
      enroll(ann.id, theirs.id);

      expect(getAudienceCounts(base.instructor.id, "all")).toEqual({
        buyers: 1,
        students: 1,
      });
      expect(getAudienceCounts(null, "all")).toEqual({
        buyers: 2,
        students: 2,
      });
    });

    it("returns zeroes for an instructor with no data", () => {
      expect(getAudienceCounts(addInstructor("Empty").id, "all")).toEqual({
        buyers: 0,
        students: 0,
      });
    });
  });

  describe("getTopBuyers", () => {
    it("ranks buyers by total spend across the instructor's courses", () => {
      const second = addCourse(base.instructor.id, "second");
      const ann = addStudent("Ann");
      const bob = addStudent("Bob");
      addPurchase(base.course.id, 5000, NOW, ann.id);
      addPurchase(base.course.id, 3000, NOW, bob.id);
      addPurchase(second.id, 4000, NOW, bob.id);

      expect(getTopBuyers(base.instructor.id, "all")).toEqual([
        {
          userId: bob.id,
          name: "Bob",
          email: "bob@example.com",
          spent: 7000,
          teamSeats: 0,
          unredeemedSeats: 0,
        },
        {
          userId: ann.id,
          name: "Ann",
          email: "ann@example.com",
          spent: 5000,
          teamSeats: 0,
          unredeemedSeats: 0,
        },
      ]);
    });

    it("stops at the 10 biggest buyers", () => {
      for (let i = 1; i <= 12; i++) {
        addPurchase(base.course.id, i * 100, NOW, addStudent(`Buyer${i}`).id);
      }

      expect(
        getTopBuyers(base.instructor.id, "all").map(({ spent }) => spent)
      ).toEqual([1200, 1100, 1000, 900, 800, 700, 600, 500, 400, 300]);
    });

    it("includes a team buyer who never enrolled, with their seats", () => {
      const manager = addStudent("Manager");
      const ann = addStudent("Ann");
      addTeamPurchase(manager.id, base.course.id, 50000, 5, [ann.id]);
      addTeamPurchase(manager.id, base.course.id, 20000, 2);
      addPurchase(base.course.id, 100, NOW, manager.id);

      // The seats must not multiply the spend: 50000 + 20000 + 100.
      expect(getTopBuyers(base.instructor.id, "all")).toEqual([
        {
          userId: manager.id,
          name: "Manager",
          email: "manager@example.com",
          spent: 70100,
          teamSeats: 7,
          unredeemedSeats: 6,
        },
      ]);
    });

    it("counts only spend and seats bought in the range", () => {
      const manager = addStudent("Manager");
      const old = "2026-01-01T00:00:00.000Z";
      addTeamPurchase(manager.id, base.course.id, 50000, 5, [], old);
      addTeamPurchase(manager.id, base.course.id, 20000, 2);

      expect(getTopBuyers(base.instructor.id, "30d")).toMatchObject([
        { spent: 20000, teamSeats: 2, unredeemedSeats: 2 },
      ]);
    });

    it("leaves out spend with other instructors unless given null", () => {
      const theirs = addCourse(addInstructor("Other").id, "theirs");
      addPurchase(base.course.id, 100);
      addPurchase(theirs.id, 7);

      expect(getTopBuyers(base.instructor.id, "all")[0].spent).toBe(100);
      expect(getTopBuyers(null, "all")[0].spent).toBe(107);
    });

    it("is empty for an instructor with no data", () => {
      expect(getTopBuyers(addInstructor("Empty").id, "all")).toEqual([]);
    });
  });

  describe("getUnredeemedSeatCount", () => {
    it("counts unredeemed seats across the instructor's team purchases", () => {
      const theirs = addCourse(addInstructor("Other").id, "theirs");
      const second = addCourse(base.instructor.id, "second");
      const manager = addStudent("Manager");
      const ann = addStudent("Ann");
      const old = "2024-01-01T00:00:00.000Z";
      addTeamPurchase(manager.id, base.course.id, 50000, 5, [ann.id]);
      addTeamPurchase(manager.id, second.id, 20000, 2, [], old);
      addTeamPurchase(manager.id, theirs.id, 30000, 3);

      expect(getUnredeemedSeatCount(base.instructor.id)).toBe(6);
      expect(getUnredeemedSeatCount(null)).toBe(9);
    });

    it("is zero for an instructor with no data", () => {
      expect(getUnredeemedSeatCount(addInstructor("Empty").id)).toBe(0);
    });
  });

  describe("getRevenueByStudent", () => {
    it("credits each redeemer with their seat's share of the team purchase", () => {
      const manager = addStudent("Manager");
      const ann = addStudent("Ann");
      const bob = addStudent("Bob");
      const cat = addStudent("Cat");
      // 10000 a seat; the 3 unredeemed seats belong to no student yet.
      addTeamPurchase(manager.id, base.course.id, 50000, 5, [ann.id, bob.id]);
      addPurchase(base.course.id, 12000, NOW, cat.id);
      enroll(cat.id, base.course.id);

      expect(getRevenueByStudent(base.instructor.id, "all")).toEqual([
        { userId: cat.id, name: "Cat", revenue: 12000 },
        { userId: ann.id, name: "Ann", revenue: 10000 },
        { userId: bob.id, name: "Bob", revenue: 10000 },
      ]);
    });

    it("adds up a student's own purchases and redeemed seats", () => {
      const second = addCourse(base.instructor.id, "second");
      const manager = addStudent("Manager");
      const ann = addStudent("Ann");
      addPurchase(base.course.id, 700, NOW, ann.id);
      enroll(ann.id, base.course.id);
      addTeamPurchase(manager.id, second.id, 1000, 2, [ann.id]);

      expect(getRevenueByStudent(base.instructor.id, "all")).toEqual([
        { userId: ann.id, name: "Ann", revenue: 1200 },
      ]);
    });

    it("rounds a seat that doesn't divide evenly to the nearest cent", () => {
      const ann = addStudent("Ann");
      addTeamPurchase(base.user.id, base.course.id, 200, 3, [ann.id]);

      expect(getRevenueByStudent(base.instructor.id, "all")).toEqual([
        { userId: ann.id, name: "Ann", revenue: 67 },
      ]);
    });

    it("leaves out a buyer who never enrolled", () => {
      addPurchase(base.course.id, 700);

      expect(getRevenueByStudent(base.instructor.id, "all")).toEqual([]);
    });

    it("follows the purchase date and the instructor", () => {
      const theirs = addCourse(addInstructor("Other").id, "theirs");
      const manager = addStudent("Manager");
      const ann = addStudent("Ann");
      const old = "2026-01-01T00:00:00.000Z";
      addTeamPurchase(manager.id, base.course.id, 100, 1, [ann.id], old);
      addTeamPurchase(manager.id, theirs.id, 7, 1, [ann.id]);

      const revenue = (id: number | null, range: "30d" | "all") =>
        getRevenueByStudent(id, range).map((student) => student.revenue);

      expect(revenue(base.instructor.id, "all")).toEqual([100]);
      expect(revenue(base.instructor.id, "30d")).toEqual([]);
      expect(revenue(null, "all")).toEqual([107]);
    });

    it("is empty for an instructor with no data", () => {
      expect(getRevenueByStudent(addInstructor("Empty").id, "all")).toEqual([]);
    });
  });

  describe("getUnansweredQuestionCount", () => {
    it("matches the questions queue for one instructor and for all", () => {
      const other = addInstructor("Other");
      const lesson = addLesson(base.course.id);
      const theirLesson = addLesson(addCourse(other.id, "theirs").id);
      const answered = comment(base.user.id, lesson.id);
      comment(base.instructor.id, lesson.id, answered.id);
      comment(base.user.id, lesson.id);
      comment(base.user.id, lesson.id);
      comment(base.user.id, theirLesson.id);

      expect(getUnansweredQuestionCount(base.instructor.id)).toBe(2);
      expect(getUnansweredQuestionCount(null)).toBe(3);
      expect(getUnansweredQuestions(base.instructor.id)).toHaveLength(2);
      expect(getUnansweredQuestions(null)).toHaveLength(3);
    });

    it("is zero for an instructor with no data", () => {
      expect(getUnansweredQuestionCount(addInstructor("Empty").id)).toBe(0);
    });
  });

  describe("getCourseRatings", () => {
    it("averages each rated course, by title, leaving out unrated ones", () => {
      const ann = addStudent("Ann");
      const bob = addStudent("Bob");
      const another = addCourse(base.instructor.id, "Another");
      addCourse(base.instructor.id, "Unrated");
      rate(base.user.id, base.course.id, 5);
      rate(ann.id, base.course.id, 4);
      rate(bob.id, base.course.id, 4);
      rate(ann.id, another.id, 2);

      expect(getCourseRatings(base.instructor.id)).toEqual([
        { courseId: another.id, title: "Another", average: 2, count: 1 },
        {
          courseId: base.course.id,
          title: "Test Course",
          average: 4.3,
          count: 3,
        },
      ]);
    });

    it("leaves out other instructors unless given null", () => {
      const theirs = addCourse(addInstructor("Other").id, "theirs");
      rate(base.user.id, base.course.id, 5);
      rate(base.user.id, theirs.id, 1);

      const titles = (instructorId: number | null) =>
        getCourseRatings(instructorId).map(({ title }) => title);

      expect(titles(base.instructor.id)).toEqual(["Test Course"]);
      expect(titles(null)).toEqual(["Test Course", "theirs"]);
    });

    it("is empty for an instructor with no data", () => {
      expect(getCourseRatings(addInstructor("Empty").id)).toEqual([]);
    });
  });

  describe("getLessonFunnel", () => {
    it("descends through the course, with each drop beside its lesson", () => {
      const [a, b, c] = addModule(base.course.id, "Module", 1, ["A", "B", "C"]);
      addLearner("Never", base.course.id);
      addLearner("One", base.course.id, [a]);
      addLearner("Two", base.course.id, [a, b]);
      addLearner("Three", base.course.id, [a, b, c]);
      addLearner("Four", base.course.id, [a, b, c]);

      expect(funnelSteps(base.course.id)).toEqual([
        ["A", 4, 1],
        ["B", 3, 1],
        ["C", 2, 1],
      ]);
    });

    it("counts a student who skipped a lesson and carried on as present", () => {
      const [a, b, c] = addModule(base.course.id, "Module", 1, ["A", "B", "C"]);
      addLearner("Skipper", base.course.id, [a, c]);
      addLearner("Quitter", base.course.id, [a, b]);

      expect(funnelSteps(base.course.id)).toEqual([
        ["A", 2, 0],
        ["B", 2, 0],
        ["C", 1, 1],
      ]);
    });

    it("counts an in-progress lesson as reached, but not one not started", () => {
      const [a, b, c] = addModule(base.course.id, "Module", 1, ["A", "B", "C"]);
      const student = addLearner("Learner", base.course.id, [a]);
      setProgress(student.id, [b], schema.LessonProgressStatus.InProgress);
      setProgress(student.id, [c], schema.LessonProgressStatus.NotStarted);

      expect(funnelSteps(base.course.id)).toEqual([
        ["A", 1, 0],
        ["B", 1, 0],
        ["C", 0, 1],
      ]);
    });

    it("groups lessons by module in course order, with subtotals", () => {
      // Inserted last module first, so row order can't pass for course order.
      const [c, d] = addModule(base.course.id, "Second", 2, ["C", "D"]);
      const [a, b] = addModule(base.course.id, "First", 1, ["A", "B"]);
      addLearner("Never", base.course.id);
      addLearner("One", base.course.id, [a]);
      addLearner("Three", base.course.id, [a, b, c]);
      addLearner("Four", base.course.id, [a, b, c, d]);

      const lesson = (
        id: number,
        title: string,
        reached: number,
        dropped: number,
        percent: number
      ) => ({ id, title, reached, dropped, percent });

      expect(getLessonFunnel(base.course.id)).toEqual([
        {
          id: expect.any(Number),
          title: "First",
          reached: 3,
          dropped: 2,
          percent: 75,
          lessons: [lesson(a, "A", 3, 1, 75), lesson(b, "B", 2, 1, 50)],
        },
        {
          id: expect.any(Number),
          title: "Second",
          reached: 2,
          dropped: 1,
          percent: 50,
          lessons: [lesson(c, "C", 2, 0, 50), lesson(d, "D", 1, 1, 25)],
        },
      ]);
    });

    it("leaves out other courses and people who aren't enrolled", () => {
      const [a] = addModule(base.course.id, "Module", 1, ["A"]);
      const other = addCourse(base.instructor.id, "other");
      const [x] = addModule(other.id, "Other", 1, ["X"]);
      addLearner("Elsewhere", other.id, [x]);
      addLearner("Both", base.course.id, [x]);
      setProgress(base.instructor.id, [a]);

      expect(funnelSteps(base.course.id)).toEqual([["A", 0, 1]]);
    });

    it("is empty without lessons and all zeroes without students", () => {
      addLearner("Early", base.course.id);
      expect(getLessonFunnel(base.course.id)).toEqual([]);

      const unsold = addCourse(base.instructor.id, "unsold");
      addModule(unsold.id, "Module", 1, ["A"]);
      expect(getLessonFunnel(unsold.id)).toMatchObject([
        { reached: 0, dropped: 0, percent: 0, lessons: [{ percent: 0 }] },
      ]);
    });
  });

  describe("getCourseCompletion", () => {
    it("averages progress over everyone enrolled, apart from who finished", () => {
      const lessons = addModule(base.course.id, "Module", 1, [
        "A",
        "B",
        "C",
        "D",
      ]);
      addLearner("Never", base.course.id);
      addLearner("Half", base.course.id, lessons.slice(0, 2));
      addLearner("Most", base.course.id, lessons.slice(0, 3));
      addLearner("Done", base.course.id, lessons);

      // (0 + 50 + 75 + 100) / 4 = 56.25, while only one of four finished.
      expect(getCourseCompletion(base.course.id)).toEqual({
        students: 4,
        lessons: 4,
        averageProgress: 56,
        finished: 1,
      });
    });

    it("gives every lesson the same weight, whatever its duration", () => {
      const [short, long] = addModule(base.course.id, "Module", 1, ["A", "B"]);
      testDb
        .update(schema.lessons)
        .set({ durationMinutes: 99 })
        .where(eq(schema.lessons.id, long))
        .run();
      addLearner("Learner", base.course.id, [short]);

      expect(getCourseCompletion(base.course.id).averageProgress).toBe(50);
    });

    it("needs every current lesson completed, ignoring the enrollment date", () => {
      const [a, b] = addModule(base.course.id, "Module", 1, ["A", "B"]);
      const marked = addLearner("Marked", base.course.id, [a]);
      setProgress(marked.id, [b], schema.LessonProgressStatus.InProgress);
      testDb.update(schema.enrollments).set({ completedAt: NOW }).run();
      addLearner("Unmarked", base.course.id, [a, b]);

      expect(getCourseCompletion(base.course.id)).toMatchObject({
        averageProgress: 75,
        finished: 1,
      });
    });

    it("leaves out other courses and people who aren't enrolled", () => {
      const [a] = addModule(base.course.id, "Module", 1, ["A"]);
      const other = addCourse(base.instructor.id, "other");
      const [x] = addModule(other.id, "Other", 1, ["X"]);
      addLearner("Learner", base.course.id, [x]);
      setProgress(base.instructor.id, [a]);

      expect(getCourseCompletion(base.course.id)).toEqual({
        students: 1,
        lessons: 1,
        averageProgress: 0,
        finished: 0,
      });
    });

    it("is zero, never NaN, without lessons or without students", () => {
      expect(getCourseCompletion(base.course.id)).toEqual({
        students: 0,
        lessons: 0,
        averageProgress: 0,
        finished: 0,
      });

      // Nobody has finished a course that has nothing in it.
      addLearner("Early", base.course.id);
      expect(getCourseCompletion(base.course.id)).toEqual({
        students: 1,
        lessons: 0,
        averageProgress: 0,
        finished: 0,
      });
    });
  });

  describe("getCourseOptions", () => {
    it("lists all the instructor's own courses by title, drafts included", () => {
      const rival = addInstructor("Rival");
      const theirs = addCourse(rival.id, "Theirs");
      const draft = addCourse(
        base.instructor.id,
        "Another",
        schema.CourseStatus.Draft
      );

      const ids = (instructorId: number | null) =>
        getCourseOptions(instructorId).map(({ id }) => id);
      expect(ids(base.instructor.id)).toEqual([draft.id, base.course.id]);
      expect(ids(rival.id)).toEqual([theirs.id]);
      expect(ids(null)).toHaveLength(3);
    });

    it("is empty for an instructor with no courses", () => {
      expect(getCourseOptions(addInstructor("New").id)).toEqual([]);
    });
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
