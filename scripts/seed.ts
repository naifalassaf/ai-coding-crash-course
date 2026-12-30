import Database from "better-sqlite3";
import { count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import path from "path";
import { fileURLToPath } from "url";
import * as schema from "../app/db/schema";
import {
  UserRole,
  CourseStatus,
  LessonProgressStatus,
  QuestionType,
  TeamMemberRole,
} from "../app/db/schema";
import { calculatePppPrice } from "../app/lib/ppp";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsFolder = path.resolve(__dirname, "../drizzle");

const sqlite = new Database("data.db");
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

const db = drizzle(sqlite, { schema });

// ─── Helpers ───

const SECONDS_PER_DAY = 24 * 60 * 60;

// Fractions are allowed: daysAgo(0.5) is twelve hours ago.
function daysAgo(n: number): string {
  return new Date(Date.now() - n * SECONDS_PER_DAY * 1000).toISOString();
}

function countRows(table: SQLiteTable): number {
  return db.select({ n: count() }).from(table).get()!.n;
}

type LessonSeed = {
  title: string;
  duration: number;
  content: string;
  videoUrl?: string;
  githubRepoUrl?: string;
};

type SeededLesson = {
  id: number;
  durationSeconds: number;
  hasVideo: boolean;
};

// Inserts a course's modules and lessons, returning the lessons in course order.
function insertModules(
  courseId: number,
  modules: { title: string; lessons: LessonSeed[] }[],
  createdDaysAgo: number
): SeededLesson[] {
  const seeded: SeededLesson[] = [];

  modules.forEach((modData, mi) => {
    const mod = db
      .insert(schema.modules)
      .values({
        courseId,
        title: modData.title,
        position: mi + 1,
        createdAt: daysAgo(createdDaysAgo - mi),
      })
      .returning()
      .get();

    modData.lessons.forEach((lessonData, li) => {
      const lesson = db
        .insert(schema.lessons)
        .values({
          moduleId: mod.id,
          title: lessonData.title,
          content: lessonData.content,
          videoUrl: lessonData.videoUrl ?? null,
          githubRepoUrl: lessonData.githubRepoUrl ?? null,
          position: li + 1,
          durationMinutes: lessonData.duration,
          createdAt: daysAgo(createdDaysAgo - mi),
        })
        .returning()
        .get();
      seeded.push({
        id: lesson.id,
        durationSeconds: lessonData.duration * 60,
        hasVideo: lessonData.videoUrl !== undefined,
      });
    });
  });

  return seeded;
}

// ─── Cohort ───
// A year of students beyond the original cast. Rows are explicit rather than
// random so that every analytics figure can be checked by hand.

// How often the real player reports its position while playing.
const HEARTBEAT_SECONDS = 10;

type CourseKey = "typescript" | "api" | "react";

type EnrollmentSeed = {
  student: string;
  course: CourseKey;
  daysAgo: number;
  /** Number (1-based) of the furthest lesson reached. 0 = never started. */
  reached: number;
  /** The furthest lesson was opened but not completed. */
  stillOnLast?: boolean;
  /** Lesson numbers passed over without ever being opened. */
  skipped?: number[];
  /** Enrolled by redeeming a seat from this team purchase, not by buying. */
  seatFrom?: string;
  /** Enrollment carries a completedAt. Rare, even among actual finishers. */
  markedFinished?: boolean;
};

// Append only — see the note on user order in seed().
const NEW_STUDENTS: { name: string; country: string }[] = [
  { name: "Noah Patel", country: "IN" },
  { name: "Ava Nguyen", country: "VN" },
  { name: "Lucas Silva", country: "BR" },
  { name: "Mia Schmidt", country: "DE" },
  { name: "Ethan Brown", country: "US" },
  { name: "Zoe Adeyemi", country: "NG" },
  { name: "Daniel Kowalski", country: "PL" },
  { name: "Chloe Dubois", country: "FR" },
  { name: "Mateo Garcia", country: "MX" },
  { name: "Hannah Lee", country: "CA" },
  { name: "Ryan Murphy", country: "US" },
  { name: "Aisha Khan", country: "PK" },
  { name: "Tyler Reed", country: "US" },
  { name: "Megan Foster", country: "US" },
  { name: "Jordan Blake", country: "US" },
  { name: "Kayla Simmons", country: "US" },
  { name: "Brandon Cole", country: "US" },
  { name: "Natalie Price", country: "US" },
  { name: "Ananya Rao", country: "IN" },
  { name: "Vikram Singh", country: "IN" },
  { name: "Deepa Iyer", country: "IN" },
  { name: "Felix Weber", country: "DE" },
  { name: "Elsa Lindqvist", country: "SE" },
  { name: "Kenji Tanaka", country: "JP" },
  { name: "Leo Martins", country: "BR" },
  { name: "Amara Mwangi", country: "KE" },
  { name: "Oscar Jensen", country: "NO" },
  { name: "Lily Harper", country: "GB" },
  { name: "Wei Tan", country: "SG" },
  { name: "Camila Torres", country: "CO" },
  { name: "Ahmed Hassan", country: "EG" },
  // Team buyers. They never enroll themselves.
  { name: "Grace Kim", country: "US" },
  { name: "Rohan Mehta", country: "IN" },
  { name: "Ingrid Bauer", country: "DE" },
];

// Bossy's five seats are seeded separately in seed(). Grace buys twice, into
// the same team, as getOrCreateTeamForUser would have it.
const TEAM_PURCHASES: {
  code: string;
  buyer: string;
  course: CourseKey;
  daysAgo: number;
  seats: number;
}[] = [
  // 6 of 8 redeemed
  {
    code: "TEAM-TYPESCRIPT",
    buyer: "Grace Kim",
    course: "typescript",
    daysAgo: 210,
    seats: 8,
  },
  // 3 of 4 redeemed, at a discounted PPP price
  {
    code: "TEAM-API-INDIA",
    buyer: "Rohan Mehta",
    course: "api",
    daysAgo: 130,
    seats: 4,
  },
  // 1 of 3 redeemed
  {
    code: "TEAM-API-US",
    buyer: "Grace Kim",
    course: "api",
    daysAgo: 60,
    seats: 3,
  },
  // 1 of 3 redeemed, during launch week
  {
    code: "TEAM-REACT",
    buyer: "Ingrid Bauer",
    course: "react",
    daysAgo: 3,
    seats: 3,
  },
];

// Planted drop-off cliffs, for checking the funnel against a known answer.
// Counts are students who reached at least that lesson (in-progress counts, and
// skipping a lesson still counts as reaching it), original cast included:
//
//   Introduction to TypeScript (27 + 4 = 31 enrolled)
//     lesson 9  "Generics Basics"    24  →  lesson 10 "Generic Constraints"  13
//     lesson 14 "Mapped Types"       13  →  lesson 15 "Conditional Types"     7
//   Building REST APIs with Node.js (21 + 3 = 24 enrolled)
//     lesson 13 "JWT Authentication" 14  →  lesson 14 "Rate Limiting"         5
//
// Changing `reached` on any row below moves these numbers.
const COHORT: EnrollmentSeed[] = [
  // ── Introduction to TypeScript ──
  {
    student: "Noah Patel",
    course: "typescript",
    daysAgo: 352,
    reached: 19,
    markedFinished: true,
  },
  {
    student: "Ava Nguyen",
    course: "typescript",
    daysAgo: 345,
    reached: 9,
    stillOnLast: true,
  },
  { student: "Lucas Silva", course: "typescript", daysAgo: 338, reached: 9 },
  { student: "Mia Schmidt", course: "typescript", daysAgo: 331, reached: 19 },
  {
    student: "Ethan Brown",
    course: "typescript",
    daysAgo: 322,
    reached: 4,
    stillOnLast: true,
  },
  { student: "Zoe Adeyemi", course: "typescript", daysAgo: 310, reached: 14 },
  {
    student: "Chloe Dubois",
    course: "typescript",
    daysAgo: 296,
    reached: 9,
    skipped: [4],
  },
  {
    student: "Hannah Lee",
    course: "typescript",
    daysAgo: 288,
    reached: 14,
    skipped: [5],
  },
  {
    student: "Aisha Khan",
    course: "typescript",
    daysAgo: 275,
    reached: 9,
    stillOnLast: true,
  },
  {
    student: "Mateo Garcia",
    course: "typescript",
    daysAgo: 240,
    reached: 14,
    stillOnLast: true,
  },
  {
    student: "Tyler Reed",
    course: "typescript",
    daysAgo: 208,
    reached: 19,
    seatFrom: "TEAM-TYPESCRIPT",
  },
  {
    student: "Megan Foster",
    course: "typescript",
    daysAgo: 207,
    reached: 9,
    stillOnLast: true,
    seatFrom: "TEAM-TYPESCRIPT",
  },
  {
    student: "Jordan Blake",
    course: "typescript",
    daysAgo: 205,
    reached: 14,
    seatFrom: "TEAM-TYPESCRIPT",
  },
  {
    student: "Kayla Simmons",
    course: "typescript",
    daysAgo: 201,
    reached: 0,
    seatFrom: "TEAM-TYPESCRIPT",
  },
  {
    student: "Daniel Kowalski",
    course: "typescript",
    daysAgo: 200,
    reached: 9,
  },
  {
    student: "Brandon Cole",
    course: "typescript",
    daysAgo: 196,
    reached: 9,
    seatFrom: "TEAM-TYPESCRIPT",
  },
  {
    student: "Natalie Price",
    course: "typescript",
    daysAgo: 180,
    reached: 16,
    stillOnLast: true,
    seatFrom: "TEAM-TYPESCRIPT",
  },
  { student: "Ananya Rao", course: "typescript", daysAgo: 120, reached: 14 },
  {
    student: "Vikram Singh",
    course: "typescript",
    daysAgo: 100,
    reached: 9,
    stillOnLast: true,
  },
  {
    student: "Felix Weber",
    course: "typescript",
    daysAgo: 85,
    reached: 19,
    skipped: [11],
  },
  { student: "Elsa Lindqvist", course: "typescript", daysAgo: 82, reached: 9 },
  {
    student: "Leo Martins",
    course: "typescript",
    daysAgo: 64,
    reached: 6,
    stillOnLast: true,
  },
  {
    student: "Oscar Jensen",
    course: "typescript",
    daysAgo: 42,
    reached: 9,
    stillOnLast: true,
  },
  { student: "Lily Harper", course: "typescript", daysAgo: 27, reached: 14 },
  { student: "Amara Mwangi", course: "typescript", daysAgo: 22, reached: 3 },
  { student: "Camila Torres", course: "typescript", daysAgo: 11, reached: 9 },
  {
    student: "Ahmed Hassan",
    course: "typescript",
    daysAgo: 4.4,
    reached: 2,
    stillOnLast: true,
  },

  // ── Building REST APIs with Node.js ──
  {
    student: "Daniel Kowalski",
    course: "api",
    daysAgo: 318,
    reached: 20,
    markedFinished: true,
  },
  { student: "Mateo Garcia", course: "api", daysAgo: 305, reached: 5 },
  { student: "Noah Patel", course: "api", daysAgo: 300, reached: 20 },
  { student: "Ryan Murphy", course: "api", daysAgo: 290, reached: 13 },
  { student: "Mia Schmidt", course: "api", daysAgo: 280, reached: 13 },
  {
    student: "Lucas Silva",
    course: "api",
    daysAgo: 250,
    reached: 13,
    stillOnLast: true,
  },
  {
    student: "Zoe Adeyemi",
    course: "api",
    daysAgo: 215,
    reached: 13,
    stillOnLast: true,
  },
  { student: "Tyler Reed", course: "api", daysAgo: 170, reached: 16 },
  { student: "Aisha Khan", course: "api", daysAgo: 150, reached: 13 },
  {
    student: "Ananya Rao",
    course: "api",
    daysAgo: 128,
    reached: 20,
    seatFrom: "TEAM-API-INDIA",
  },
  {
    student: "Vikram Singh",
    course: "api",
    daysAgo: 127,
    reached: 13,
    seatFrom: "TEAM-API-INDIA",
  },
  {
    student: "Deepa Iyer",
    course: "api",
    daysAgo: 121,
    reached: 10,
    stillOnLast: true,
    seatFrom: "TEAM-API-INDIA",
  },
  {
    student: "Jordan Blake",
    course: "api",
    daysAgo: 110,
    reached: 13,
    stillOnLast: true,
  },
  { student: "Ava Nguyen", course: "api", daysAgo: 95, reached: 13 },
  { student: "Brandon Cole", course: "api", daysAgo: 75, reached: 4 },
  { student: "Kenji Tanaka", course: "api", daysAgo: 71, reached: 13 },
  {
    student: "Ethan Brown",
    course: "api",
    daysAgo: 58,
    reached: 8,
    stillOnLast: true,
    seatFrom: "TEAM-API-US",
  },
  {
    student: "Elsa Lindqvist",
    course: "api",
    daysAgo: 52,
    reached: 20,
    skipped: [6],
  },
  { student: "Amara Mwangi", course: "api", daysAgo: 48, reached: 7 },
  {
    student: "Wei Tan",
    course: "api",
    daysAgo: 18,
    reached: 3,
    stillOnLast: true,
  },
  {
    student: "Camila Torres",
    course: "api",
    daysAgo: 6.3,
    reached: 1,
    stillOnLast: true,
  },

  // ── Modern React Patterns — launched 6 days ago ──
  { student: "Mia Schmidt", course: "react", daysAgo: 5.8, reached: 5 },
  {
    student: "Hannah Lee",
    course: "react",
    daysAgo: 5.5,
    reached: 4,
    stillOnLast: true,
  },
  { student: "Emma Wilson", course: "react", daysAgo: 5.2, reached: 4 },
  { student: "Tyler Reed", course: "react", daysAgo: 4.9, reached: 6 },
  {
    student: "Chloe Dubois",
    course: "react",
    daysAgo: 4.6,
    reached: 3,
    stillOnLast: true,
  },
  {
    student: "Megan Foster",
    course: "react",
    daysAgo: 4.2,
    reached: 2,
    stillOnLast: true,
  },
  { student: "Ananya Rao", course: "react", daysAgo: 3.8, reached: 3 },
  {
    student: "James Park",
    course: "react",
    daysAgo: 3.1,
    reached: 2,
    stillOnLast: true,
  },
  { student: "Ryan Murphy", course: "react", daysAgo: 2.7, reached: 2 },
  {
    student: "Felix Weber",
    course: "react",
    daysAgo: 2.5,
    reached: 1,
    stillOnLast: true,
    seatFrom: "TEAM-REACT",
  },
  { student: "Kenji Tanaka", course: "react", daysAgo: 2.1, reached: 1 },
  {
    student: "Natalie Price",
    course: "react",
    daysAgo: 1.3,
    reached: 1,
    stillOnLast: true,
  },
  { student: "Lily Harper", course: "react", daysAgo: 0.9, reached: 0 },
];

// Cycled through by students who complete a lesson with a quiz.
const QUIZ_OUTCOMES: ("pass" | "fail")[][] = [
  ["pass"],
  ["fail", "pass"],
  ["pass"],
  ["fail"],
  ["fail", "fail", "pass"],
];

function firstActivityDaysAgo(name: string): number {
  return Math.max(
    ...COHORT.filter((e) => e.student === name).map((e) => e.daysAgo),
    ...TEAM_PURCHASES.filter((t) => t.buyer === name).map((t) => t.daysAgo)
  );
}

// ─── Seed Data ───

async function seed() {
  console.log("Seeding database...");

  // Drop and recreate tables for a clean seed
  sqlite.exec(`
    DROP TABLE IF EXISTS comments;
    DROP TABLE IF EXISTS course_ratings;
    DROP TABLE IF EXISTS video_watch_events;
    DROP TABLE IF EXISTS quiz_answers;
    DROP TABLE IF EXISTS quiz_attempts;
    DROP TABLE IF EXISTS quiz_options;
    DROP TABLE IF EXISTS quiz_questions;
    DROP TABLE IF EXISTS quizzes;
    DROP TABLE IF EXISTS lesson_progress;
    DROP TABLE IF EXISTS coupons;
    DROP TABLE IF EXISTS team_members;
    DROP TABLE IF EXISTS teams;
    DROP TABLE IF EXISTS purchases;
    DROP TABLE IF EXISTS enrollments;
    DROP TABLE IF EXISTS lessons;
    DROP TABLE IF EXISTS modules;
    DROP TABLE IF EXISTS courses;
    DROP TABLE IF EXISTS categories;
    DROP TABLE IF EXISTS users;
    DROP TABLE IF EXISTS __drizzle_migrations;
  `);

  // Create tables using the same Drizzle migrations as the live database
  migrate(db, { migrationsFolder });

  console.log("Tables created.");

  // ─── Users ───
  // The original cast comes first, then Bossy, then everyone else. Append new
  // people at the end: comments, progress and coupon redemptions below pick the
  // original students by array position.

  const [admin] = db
    .insert(schema.users)
    .values({
      name: "Alex Rivera",
      email: "alex.rivera@ralph.dev",
      role: UserRole.Admin,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=alex",
      createdAt: daysAgo(400),
    })
    .returning()
    .all();

  const [instructor1] = db
    .insert(schema.users)
    .values({
      name: "Sarah Chen",
      email: "sarah.chen@ralph.dev",
      role: UserRole.Instructor,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=sarah",
      bio: "Senior TypeScript engineer with 10 years of experience building large-scale web applications. Previously at Stripe and Vercel. Passionate about type safety and developer tooling.",
      createdAt: daysAgo(380),
    })
    .returning()
    .all();

  const [instructor2] = db
    .insert(schema.users)
    .values({
      name: "Marcus Johnson",
      email: "marcus.johnson@ralph.dev",
      role: UserRole.Instructor,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=marcus",
      bio: "Full-stack developer and API architect specializing in Node.js and cloud infrastructure. Has built and scaled APIs serving millions of requests daily. Conference speaker and open-source contributor.",
      createdAt: daysAgo(350),
    })
    .returning()
    .all();

  const students = db
    .insert(schema.users)
    .values([
      {
        name: "Emma Wilson",
        email: "emma.wilson@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=emma",
        createdAt: daysAgo(60),
      },
      {
        name: "James Park",
        email: "james.park@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=james",
        createdAt: daysAgo(55),
      },
      {
        name: "Olivia Martinez",
        email: "olivia.martinez@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=olivia",
        createdAt: daysAgo(45),
      },
      {
        name: "Liam Thompson",
        email: "liam.thompson@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=liam",
        createdAt: daysAgo(30),
      },
      {
        name: "Sophia Davis",
        email: "sophia.davis@student.dev",
        role: UserRole.Student,
        avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=sophia",
        createdAt: daysAgo(20),
      },
    ])
    .returning()
    .all();

  const [bossy] = db
    .insert(schema.users)
    .values({
      name: "Bossy McBossface",
      email: "bossy.mcbossface@student.dev",
      role: UserRole.Student,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=bossy",
      createdAt: daysAgo(40),
    })
    .returning()
    .all();

  // An instructor with no courses, so the analytics empty state is reachable.
  db.insert(schema.users)
    .values({
      name: "Daniela Ortiz",
      email: "daniela.ortiz@ralph.dev",
      role: UserRole.Instructor,
      avatarUrl: "https://api.dicebear.com/9.x/avataaars/svg?seed=daniela",
      bio: "Data engineer turned educator, currently planning a first course on analytics pipelines.",
      createdAt: daysAgo(12),
    })
    .run();

  const newStudents = db
    .insert(schema.users)
    .values(
      NEW_STUDENTS.map(({ name }) => ({
        name,
        email: `${name.toLowerCase().replace(" ", ".")}@student.dev`,
        role: UserRole.Student,
        avatarUrl: `https://api.dicebear.com/9.x/avataaars/svg?seed=${name.split(" ")[0].toLowerCase()}`,
        createdAt: daysAgo(firstActivityDaysAgo(name) + 1),
      }))
    )
    .returning()
    .all();

  console.log(`Created ${countRows(schema.users)} users.`);

  // ─── Categories ───

  const categoriesData = db
    .insert(schema.categories)
    .values([
      { name: "Programming", slug: "programming" },
      { name: "Design", slug: "design" },
      { name: "Data Science", slug: "data-science" },
      { name: "DevOps", slug: "devops" },
      { name: "Marketing", slug: "marketing" },
    ])
    .returning()
    .all();

  const catBySlug = Object.fromEntries(categoriesData.map((c) => [c.slug, c]));

  console.log(`Created ${categoriesData.length} categories.`);

  // ─── Course 1: Introduction to TypeScript (Sarah Chen) ───

  const [course1] = db
    .insert(schema.courses)
    .values({
      title: "Introduction to TypeScript",
      slug: "introduction-to-typescript",
      description:
        "Master TypeScript from the ground up. Learn type annotations, interfaces, generics, and advanced patterns that will make your JavaScript code safer and more maintainable. Includes hands-on projects and real-world examples.",
      salesCopy: `## Why TypeScript?

If you've been writing JavaScript and wondering why your code breaks in production with cryptic "undefined is not a function" errors, TypeScript is the answer you've been looking for.

TypeScript adds a powerful type system on top of JavaScript that catches bugs before they ever reach your users. It's not just about finding errors — it's about writing code with confidence, knowing that your editor understands your code as well as you do.

## What You'll Learn

This course takes you from zero TypeScript knowledge to confidently using advanced patterns in real projects. We start with the basics — type annotations, interfaces, and simple generics — and build up to discriminated unions, mapped types, conditional types, and template literal types.

Every concept is taught through practical examples. You won't just learn what a generic is — you'll learn when and why to use one, and how to constrain them for maximum type safety.

### Course Highlights

- **19 lessons** across 5 modules, from setup to advanced patterns
- **Hands-on quizzes** to test your understanding as you go
- **Real-world React examples** showing TypeScript in production code
- **Error handling patterns** using Result types and discriminated unions

## Who Is This Course For?

This course is perfect for JavaScript developers who want to level up their code quality. Whether you're working on a personal project or a large team codebase, TypeScript will make your development experience faster, safer, and more enjoyable.

No prior TypeScript experience required — just a solid understanding of JavaScript fundamentals.

## What Makes This Course Different

Unlike courses that just show you syntax, this course focuses on *thinking in types*. You'll learn to design your types first and let them guide your implementation, catching entire categories of bugs at compile time instead of runtime.

By the end of this course, you'll understand why TypeScript has become the default choice for serious JavaScript development.`,
      instructorId: instructor1.id,
      categoryId: catBySlug["programming"].id,
      status: CourseStatus.Published,
      coverImageUrl: "/images/course-typescript.svg",
      price: 4999,
      createdAt: daysAgo(365),
      updatedAt: daysAgo(10),
    })
    .returning()
    .all();

  // Course 1 modules and lessons
  const c1Modules = [
    {
      title: "Getting Started with TypeScript",
      lessons: [
        {
          title: "What is TypeScript?",
          duration: 8,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          githubRepoUrl:
            "https://github.com/total-typescript/ts-intro-what-is-ts",
          content: `## What is TypeScript?

TypeScript is a typed superset of JavaScript that compiles to plain JavaScript. It adds optional static typing and class-based object-oriented programming to the language.

### Why TypeScript?

- Catch errors at compile time instead of runtime
- Better IDE support with autocompletion
- Easier to refactor large codebases
- Self-documenting code through types`,
        },
        {
          title: "Installing and Configuring TypeScript",
          duration: 12,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Setting Up TypeScript

Let's get TypeScript installed and configured in your development environment.

### Installation

\`\`\`bash
npm install -g typescript
tsc --version
\`\`\`

### tsconfig.json

The \`tsconfig.json\` file configures the TypeScript compiler options for your project.`,
        },
        {
          title: "Your First TypeScript Program",
          duration: 15,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          githubRepoUrl:
            "https://github.com/total-typescript/ts-intro-first-program",
          content: `## Hello, TypeScript!

Let's write our first TypeScript program and see the compilation process in action.

\`\`\`typescript
function greet(name: string): string {
  return \\\`Hello, \\\${name}!\\\`;
}

console.log(greet('World'));
\`\`\``,
        },
      ],
    },
    {
      title: "Type System Fundamentals",
      lessons: [
        {
          title: "Primitive Types",
          duration: 10,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Primitive Types

TypeScript supports the same primitive types as JavaScript, plus a few extras.

- \`string\` — text values
- \`number\` — numeric values (integer and float)
- \`boolean\` — true/false
- \`null\` and \`undefined\`
- \`symbol\` and \`bigint\``,
        },
        {
          title: "Arrays and Tuples",
          duration: 12,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Arrays and Tuples

Learn how to type arrays and fixed-length tuples in TypeScript.

\`\`\`typescript
const numbers: number[] = [1, 2, 3];
const pair: [string, number] = ['age', 25];
\`\`\``,
        },
        {
          title: "Type Aliases and Interfaces",
          duration: 18,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Type Aliases vs Interfaces

Both type aliases and interfaces let you define custom types, but they have subtle differences.

### Type Alias

\`\`\`typescript
type User = {
  name: string;
  age: number;
};
\`\`\`

### Interface

\`\`\`typescript
interface User {
  name: string;
  age: number;
}
\`\`\``,
        },
        {
          title: "Union and Intersection Types",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Union and Intersection Types

Combine types in powerful ways using unions (\`|\`) and intersections (\`&\`).

\`\`\`typescript
type StringOrNumber = string | number;
type Named = { name: string };
type Aged = { age: number };
type Person = Named & Aged;
\`\`\``,
        },
      ],
    },
    {
      title: "Functions and Generics",
      lessons: [
        {
          title: "Function Types",
          duration: 11,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Typing Functions

TypeScript lets you type function parameters, return values, and even the function itself.

\`\`\`typescript
function add(a: number, b: number): number {
  return a + b;
}

const multiply: (a: number, b: number) => number = (a, b) => a * b;
\`\`\``,
        },
        {
          title: "Generics Basics",
          duration: 20,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          githubRepoUrl:
            "https://github.com/total-typescript/ts-generics-basics",
          content: `## Introduction to Generics

Generics let you write reusable code that works with multiple types while maintaining type safety.

\`\`\`typescript
function identity<T>(value: T): T {
  return value;
}

const str = identity('hello'); // string
const num = identity(42); // number
\`\`\``,
        },
        {
          title: "Generic Constraints",
          duration: 16,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Constraining Generics

Use \`extends\` to limit what types a generic can accept.

\`\`\`typescript
function getLength<T extends { length: number }>(item: T): number {
  return item.length;
}

getLength('hello'); // OK
getLength([1, 2, 3]); // OK
// getLength(42); // Error!
\`\`\``,
        },
        {
          title: "Utility Types",
          duration: 15,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Built-in Utility Types

TypeScript provides several utility types for common type transformations.

- \`Partial<T>\` — makes all properties optional
- \`Required<T>\` — makes all properties required
- \`Pick<T, K>\` — selects specific properties
- \`Omit<T, K>\` — excludes specific properties
- \`Record<K, V>\` — creates an object type with keys K and values V`,
        },
      ],
    },
    {
      title: "Advanced Patterns",
      lessons: [
        {
          title: "Discriminated Unions",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Discriminated Unions

A pattern that combines union types with literal types to create type-safe tagged unions.

\`\`\`typescript
type Shape =
  | { kind: 'circle'; radius: number }
  | { kind: 'rectangle'; width: number; height: number };

function area(shape: Shape): number {
  switch (shape.kind) {
    case 'circle': return Math.PI * shape.radius ** 2;
    case 'rectangle': return shape.width * shape.height;
  }
}
\`\`\``,
        },
        {
          title: "Type Guards and Narrowing",
          duration: 13,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Type Guards

Type guards are expressions that narrow a type within a conditional block.

\`\`\`typescript
function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function process(value: string | number) {
  if (isString(value)) {
    console.log(value.toUpperCase()); // string
  } else {
    console.log(value.toFixed(2)); // number
  }
}
\`\`\``,
        },
        {
          title: "Mapped Types",
          duration: 17,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Mapped Types

Create new types by transforming each property of an existing type.

\`\`\`typescript
type Readonly<T> = {
  readonly [K in keyof T]: T[K];
};

type Optional<T> = {
  [K in keyof T]?: T[K];
};
\`\`\``,
        },
        {
          title: "Conditional Types",
          duration: 19,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Conditional Types

Types that depend on a condition, similar to ternary expressions but at the type level.

\`\`\`typescript
type IsString<T> = T extends string ? true : false;

type A = IsString<'hello'>; // true
type B = IsString<42>; // false
\`\`\``,
        },
        {
          title: "Template Literal Types",
          duration: 10,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Template Literal Types

Construct string types using template literal syntax.

\`\`\`typescript
type Color = 'red' | 'blue' | 'green';
type CSSProperty = \\\`color-\\\${Color}\\\`;
// 'color-red' | 'color-blue' | 'color-green'
\`\`\``,
        },
      ],
    },
    {
      title: "Real-World TypeScript",
      lessons: [
        {
          title: "TypeScript with React",
          duration: 22,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          githubRepoUrl:
            "https://github.com/total-typescript/ts-react-examples",
          content: `## TypeScript + React

Learn how to use TypeScript effectively in React applications.

\`\`\`typescript
interface ButtonProps {
  label: string;
  onClick: () => void;
  variant?: 'primary' | 'secondary';
}

function Button({ label, onClick, variant = 'primary' }: ButtonProps) {
  return <button onClick={onClick} className={variant}>{label}</button>;
}
\`\`\``,
        },
        {
          title: "Error Handling Patterns",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
          content: `## Error Handling in TypeScript

Strategies for handling errors in a type-safe way.

\`\`\`typescript
type Result<T, E = Error> =
  | { ok: true; value: T }
  | { ok: false; error: E };

function divide(a: number, b: number): Result<number> {
  if (b === 0) return { ok: false, error: new Error('Division by zero') };
  return { ok: true, value: a / b };
}
\`\`\``,
        },
        {
          title: "Course Wrap-Up and Next Steps",
          duration: 8,
          content: `## Congratulations!

You've completed the Introduction to TypeScript course. Here's what we covered:

- TypeScript fundamentals and type system
- Functions, generics, and utility types
- Advanced patterns like discriminated unions and mapped types
- Real-world usage with React

### Next Steps

Practice by converting an existing JavaScript project to TypeScript. Start with strict mode enabled and work through the errors one by one.`,
        },
      ],
    },
  ];

  const course1Lessons = insertModules(course1.id, c1Modules, 365);
  const course1LessonIds = course1Lessons.map((l) => l.id);

  console.log(
    `Created course "${course1.title}" with ${c1Modules.length} modules and ${course1LessonIds.length} lessons.`
  );

  // ─── Course 2: Building REST APIs with Node.js (Marcus Johnson) ───

  const [course2] = db
    .insert(schema.courses)
    .values({
      title: "Building REST APIs with Node.js",
      slug: "building-rest-apis-with-nodejs",
      description:
        "Learn to build production-ready REST APIs using Node.js and Express. Covers routing, middleware, authentication, database integration, error handling, testing, and deployment best practices.",
      salesCopy: `## Build APIs That Actually Work in Production

Most API tutorials teach you how to return JSON from an endpoint. This course teaches you how to build APIs that handle real traffic, real users, and real problems — the kind you'll face on the job.

From your first Express route to deploying a production-ready API, you'll learn every layer of the stack: routing, middleware, validation, authentication, database integration, testing, and deployment.

## What You'll Build

Throughout this course, you'll build a complete REST API from scratch. Not a toy project — a properly structured API with authentication, input validation, error handling, pagination, and tests.

### Topics Covered

- **Express fundamentals** — routing, middleware chains, request/response lifecycle
- **Input validation with Zod** — never trust user input, validate everything
- **Database integration** — Drizzle ORM with SQLite, CRUD operations, transactions
- **JWT authentication** — secure your endpoints with industry-standard tokens
- **Security hardening** — rate limiting, CORS, security headers with Helmet
- **Testing** — unit tests with Vitest, integration tests with Supertest
- **Deployment** — environment config, process management, CI/CD basics

## Who Should Take This Course?

This course is designed for developers who know JavaScript and want to build backend services. If you've built frontends but never created your own API, this is the perfect next step.

You should be comfortable with JavaScript basics — functions, async/await, and working with objects. No backend experience required.

## Why Node.js for APIs?

Node.js lets you use the same language on both frontend and backend. Its non-blocking I/O model handles concurrent requests efficiently, and the npm ecosystem gives you battle-tested libraries for every common backend task.

Express is the most widely-used Node.js web framework for a reason — it's minimal, flexible, and has a massive community. The patterns you learn here will transfer to any Node.js framework.

## 20 Lessons, 5 Modules, Zero Fluff

Every lesson is focused and practical. No 45-minute lectures where 40 minutes are filler. Each lesson teaches one concept, shows you how to implement it, and moves on.`,
      instructorId: instructor2.id,
      categoryId: catBySlug["programming"].id,
      status: CourseStatus.Published,
      coverImageUrl: "/images/course-nodejs.svg",
      price: 5999,
      createdAt: daysAgo(330),
      updatedAt: daysAgo(5),
    })
    .returning()
    .all();

  const c2Modules = [
    {
      title: "API Fundamentals",
      lessons: [
        {
          title: "What is a REST API?",
          duration: 10,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## REST API Fundamentals

REST (Representational State Transfer) is an architectural style for designing networked applications. RESTful APIs use HTTP methods to perform CRUD operations on resources.

### Key Principles

- Stateless communication
- Resource-based URLs
- Standard HTTP methods (GET, POST, PUT, DELETE)
- JSON as the data format`,
        },
        {
          title: "Setting Up Express",
          duration: 15,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          githubRepoUrl:
            "https://github.com/total-typescript/rest-api-express-setup",
          content: `## Express.js Setup

Express is the most popular Node.js web framework for building APIs.

\`\`\`javascript
import express from 'express';

const app = express();
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.listen(3000, () => console.log('Server running on port 3000'));
\`\`\``,
        },
        {
          title: "HTTP Methods and Status Codes",
          duration: 12,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## HTTP Methods

- **GET** — Retrieve resources (200 OK)
- **POST** — Create resources (201 Created)
- **PUT** — Update resources (200 OK)
- **DELETE** — Remove resources (204 No Content)

### Common Status Codes

- 200 OK, 201 Created, 204 No Content
- 400 Bad Request, 401 Unauthorized, 404 Not Found
- 500 Internal Server Error`,
        },
        {
          title: "Request and Response Objects",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Working with Request & Response

Express provides rich request and response objects for handling HTTP communication.

\`\`\`javascript
app.post('/api/users', (req, res) => {
  const { name, email } = req.body;
  // ... create user
  res.status(201).json({ id: 1, name, email });
});
\`\`\``,
        },
      ],
    },
    {
      title: "Routing and Middleware",
      lessons: [
        {
          title: "Express Router",
          duration: 13,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Organizing Routes

Use Express Router to organize your API endpoints into logical groups.

\`\`\`javascript
import { Router } from 'express';

const userRouter = Router();
userRouter.get('/', getUsers);
userRouter.get('/:id', getUserById);
userRouter.post('/', createUser);

app.use('/api/users', userRouter);
\`\`\``,
        },
        {
          title: "Custom Middleware",
          duration: 16,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Middleware in Express

Middleware functions have access to the request, response, and next function in the request-response cycle.

\`\`\`javascript
function logger(req, res, next) {
  console.log(\\\`\\\${req.method} \\\${req.url}\\\`);
  next();
}

function authenticate(req, res, next) {
  const token = req.headers.authorization;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  next();
}
\`\`\``,
        },
        {
          title: "Error Handling Middleware",
          duration: 11,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Centralized Error Handling

Express supports error-handling middleware with four parameters.

\`\`\`javascript
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({
    error: err.message || 'Internal Server Error'
  });
});
\`\`\``,
        },
        {
          title: "Validation with Zod",
          duration: 18,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Request Validation

Use Zod to validate request bodies, query parameters, and URL parameters.

\`\`\`javascript
import { z } from 'zod';

const CreateUserSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  age: z.number().int().positive().optional()
});

app.post('/api/users', (req, res) => {
  const result = CreateUserSchema.safeParse(req.body);
  if (!result.success) return res.status(400).json(result.error);
  // ... create user with result.data
});
\`\`\``,
        },
      ],
    },
    {
      title: "Database Integration",
      lessons: [
        {
          title: "Connecting to a Database",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Database Setup

Learn how to connect your API to a database using an ORM.

\`\`\`javascript
import { drizzle } from 'drizzle-orm/better-sqlite3';
import Database from 'better-sqlite3';

const sqlite = new Database('app.db');
const db = drizzle(sqlite);
\`\`\``,
        },
        {
          title: "CRUD Operations",
          duration: 20,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          githubRepoUrl:
            "https://github.com/total-typescript/rest-api-crud-operations",
          content: `## Building CRUD Endpoints

Implement Create, Read, Update, Delete operations for your API resources.

\`\`\`javascript
// Create
app.post('/api/posts', async (req, res) => {
  const post = await db.insert(posts).values(req.body).returning();
  res.status(201).json(post);
});

// Read
app.get('/api/posts/:id', async (req, res) => {
  const post = await db.select().from(posts).where(eq(posts.id, req.params.id));
  if (!post) return res.status(404).json({ error: 'Not found' });
  res.json(post);
});
\`\`\``,
        },
        {
          title: "Pagination and Filtering",
          duration: 15,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Pagination

Implement cursor-based and offset-based pagination for list endpoints.

\`\`\`javascript
app.get('/api/posts', async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 10;
  const offset = (page - 1) * limit;

  const results = await db.select().from(posts)
    .limit(limit).offset(offset);
  res.json({ data: results, page, limit });
});
\`\`\``,
        },
        {
          title: "Transactions",
          duration: 12,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Database Transactions

Use transactions to ensure data consistency when multiple operations must succeed or fail together.

\`\`\`javascript
await db.transaction(async (tx) => {
  const [order] = await tx.insert(orders).values({ userId, total }).returning();
  for (const item of items) {
    await tx.insert(orderItems).values({ orderId: order.id, ...item });
  }
});
\`\`\``,
        },
      ],
    },
    {
      title: "Authentication and Security",
      lessons: [
        {
          title: "JWT Authentication",
          duration: 22,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## JSON Web Tokens

Implement JWT-based authentication for your API.

\`\`\`javascript
import jwt from 'jsonwebtoken';

app.post('/api/login', async (req, res) => {
  const user = await findUser(req.body.email);
  const token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET, {
    expiresIn: '7d'
  });
  res.json({ token });
});
\`\`\``,
        },
        {
          title: "Rate Limiting",
          duration: 10,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Rate Limiting

Protect your API from abuse by limiting the number of requests per client.

\`\`\`javascript
import rateLimit from 'express-rate-limit';

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100 // limit each IP to 100 requests per window
});

app.use('/api/', limiter);
\`\`\``,
        },
        {
          title: "CORS and Security Headers",
          duration: 11,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## CORS Configuration

Configure Cross-Origin Resource Sharing for your API.

\`\`\`javascript
import cors from 'cors';
import helmet from 'helmet';

app.use(cors({ origin: 'https://yourapp.com' }));
app.use(helmet());
\`\`\``,
        },
      ],
    },
    {
      title: "Testing and Deployment",
      lessons: [
        {
          title: "Unit Testing API Routes",
          duration: 18,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Testing with Vitest and Supertest

Write tests for your API endpoints using Vitest and Supertest.

\`\`\`javascript
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../app';

describe('GET /api/users', () => {
  it('returns a list of users', async () => {
    const res = await request(app).get('/api/users');
    expect(res.status).toBe(200);
    expect(res.body).toBeInstanceOf(Array);
  });
});
\`\`\``,
        },
        {
          title: "Integration Testing",
          duration: 16,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Integration Tests

Test complete request flows including database interactions.

\`\`\`javascript
describe('User CRUD', () => {
  it('creates and retrieves a user', async () => {
    const createRes = await request(app)
      .post('/api/users')
      .send({ name: 'Test', email: 'test@test.com' });
    expect(createRes.status).toBe(201);

    const getRes = await request(app)
      .get(\\\`/api/users/\\\${createRes.body.id}\\\`);
    expect(getRes.body.name).toBe('Test');
  });
});
\`\`\``,
        },
        {
          title: "Environment Variables and Config",
          duration: 9,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Configuration Management

Manage environment-specific settings with environment variables.

\`\`\`javascript
const config = {
  port: process.env.PORT || 3000,
  dbUrl: process.env.DATABASE_URL || 'sqlite:app.db',
  jwtSecret: process.env.JWT_SECRET || 'dev-secret'
};
\`\`\``,
        },
        {
          title: "Deploying Your API",
          duration: 14,
          videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
          content: `## Deployment

Deploy your Node.js API to production. We'll cover various hosting options and best practices.

### Deployment Checklist

- Set NODE_ENV=production
- Use a process manager (PM2)
- Set up logging and monitoring
- Configure HTTPS
- Set up CI/CD pipeline`,
        },
        {
          title: "Course Wrap-Up",
          duration: 7,
          content: `## Congratulations!

You've completed the Building REST APIs course. You now have the skills to build, test, and deploy production-ready APIs with Node.js.

### Key Takeaways

- RESTful design principles
- Express routing and middleware
- Database integration and transactions
- Authentication and security
- Testing and deployment`,
        },
      ],
    },
  ];

  const course2Lessons = insertModules(course2.id, c2Modules, 330);
  const course2LessonIds = course2Lessons.map((l) => l.id);

  console.log(
    `Created course "${course2.title}" with ${c2Modules.length} modules and ${course2LessonIds.length} lessons.`
  );

  // ─── Course 3: Modern React Patterns (Sarah Chen) ───
  // Launched 6 days ago, so the 7-day range has a launch week to show.

  const [course3] = db
    .insert(schema.courses)
    .values({
      title: "Modern React Patterns",
      slug: "modern-react-patterns",
      description:
        "Write React components that stay easy to change. Covers composition, custom hooks, reducers, context, and data loading patterns used in production apps.",
      salesCopy: `## React That Stays Easy to Change

Most React codebases don't break all at once. They get slower to change, one prop at a time. This course teaches the patterns that keep components small, composable, and predictable.

### What You'll Learn

- **Composition** over configuration
- **Custom hooks** that isolate behaviour
- **Reducers and context** for shared state
- **Suspense** for loading data`,
      instructorId: instructor1.id,
      categoryId: catBySlug["programming"].id,
      status: CourseStatus.Published,
      price: 7999,
      createdAt: daysAgo(20),
      updatedAt: daysAgo(6),
    })
    .returning()
    .all();

  const course3Lessons = insertModules(
    course3.id,
    [
      {
        title: "Component Design",
        lessons: [
          {
            title: "Composition over Configuration",
            duration: 11,
            videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
            content:
              "## Composition\n\nPass children instead of adding another boolean prop.",
          },
          {
            title: "Compound Components",
            duration: 14,
            videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
            content:
              "## Compound Components\n\nLet related components share state implicitly, the way `<select>` and `<option>` do.",
          },
          {
            title: "Controlled and Uncontrolled Inputs",
            duration: 12,
            videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
            content:
              "## Who Owns the State?\n\nDecide whether the parent or the DOM is the source of truth.",
          },
        ],
      },
      {
        title: "State and Data",
        lessons: [
          {
            title: "Custom Hooks",
            duration: 16,
            videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
            content:
              "## Custom Hooks\n\nExtract behaviour, not markup, into reusable functions.",
          },
          {
            title: "Reducers and Context",
            duration: 18,
            videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
            content:
              "## Reducers and Context\n\nModel state changes as events and share them without prop drilling.",
          },
          {
            title: "Loading Data with Suspense",
            duration: 15,
            videoUrl: "https://www.youtube.com/watch?v=zQnBQ4tB3ZA",
            content:
              "## Suspense\n\nDeclare loading states where they belong in the tree.",
          },
        ],
      },
    ],
    20
  );

  // ─── Course 4: Docker for Node.js Developers (Marcus Johnson) ───
  // Published but never sold: no purchases, enrollments or progress.

  const [course4] = db
    .insert(schema.courses)
    .values({
      title: "Docker for Node.js Developers",
      slug: "docker-for-nodejs-developers",
      description:
        "Package, run, and ship Node.js applications with Docker, from a first Dockerfile to a multi-service development environment.",
      salesCopy: `## Stop Saying "It Works on My Machine"

Learn just enough Docker to package a Node.js app, run it alongside its database, and ship the same image to production.`,
      instructorId: instructor2.id,
      categoryId: catBySlug["devops"].id,
      status: CourseStatus.Published,
      price: 3999,
      createdAt: daysAgo(45),
      updatedAt: daysAgo(45),
    })
    .returning()
    .all();

  insertModules(
    course4.id,
    [
      {
        title: "Containers for Node.js",
        lessons: [
          {
            title: "Images and Containers",
            duration: 9,
            videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
            content:
              "## Images and Containers\n\nAn image is a template. A container is a running instance of it.",
          },
          {
            title: "Writing a Dockerfile",
            duration: 14,
            videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
            content:
              "## Your First Dockerfile\n\nOrder the layers so that dependencies are cached.",
          },
          {
            title: "Docker Compose for Development",
            duration: 16,
            videoUrl: "https://www.youtube.com/watch?v=lsMQRaeKNDk",
            content:
              "## Docker Compose\n\nRun your API and its database with one command.",
          },
        ],
      },
    ],
    45
  );

  // ─── Course 5: Advanced Type-Level TypeScript (Sarah Chen) ───
  // Still a draft, so it cannot have been bought.

  const [course5] = db
    .insert(schema.courses)
    .values({
      title: "Advanced Type-Level TypeScript",
      slug: "advanced-type-level-typescript",
      description:
        "Treat the type system as a programming language: recursion, inference, and type-level testing.",
      salesCopy: `## Program in Types

A follow-up to Introduction to TypeScript for developers who want to write the types other people use.`,
      instructorId: instructor1.id,
      categoryId: catBySlug["programming"].id,
      status: CourseStatus.Draft,
      price: 8999,
      createdAt: daysAgo(14),
      updatedAt: daysAgo(2),
    })
    .returning()
    .all();

  insertModules(
    course5.id,
    [
      {
        title: "Types as a Language",
        lessons: [
          {
            title: "Inference with infer",
            duration: 15,
            content:
              "## The infer Keyword\n\nPull a type out of the middle of another type.",
          },
          {
            title: "Recursive Types",
            duration: 18,
            content:
              "## Recursive Types\n\nLoop over tuples and strings at the type level.",
          },
        ],
      },
    ],
    14
  );

  console.log(`Created ${countRows(schema.courses)} courses in total.`);

  // ─── Quizzes ───
  // Add quizzes to some lessons in both courses

  // Quiz 1: TypeScript Basics Quiz (attached to "Your First TypeScript Program", lesson 3 of course 1)
  const [quiz1] = db
    .insert(schema.quizzes)
    .values({
      lessonId: course1LessonIds[2], // "Your First TypeScript Program"
      title: "TypeScript Basics Quiz",
      passingScore: 0.7,
    })
    .returning()
    .all();

  const quiz1Questions = [
    {
      text: "What does TypeScript compile to?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "JavaScript", correct: true },
        { text: "WebAssembly", correct: false },
        { text: "Java bytecode", correct: false },
        { text: "Machine code", correct: false },
      ],
    },
    {
      text: "TypeScript is a superset of JavaScript.",
      type: QuestionType.TrueFalse,
      options: [
        { text: "True", correct: true },
        { text: "False", correct: false },
      ],
    },
    {
      text: "Which file configures the TypeScript compiler?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "tsconfig.json", correct: true },
        { text: "package.json", correct: false },
        { text: "typescript.config.js", correct: false },
        { text: ".tsrc", correct: false },
      ],
    },
  ];

  const quiz1OptionIds: {
    questionId: number;
    optionId: number;
    correct: boolean;
  }[] = [];

  for (let qi = 0; qi < quiz1Questions.length; qi++) {
    const q = quiz1Questions[qi];
    const [question] = db
      .insert(schema.quizQuestions)
      .values({
        quizId: quiz1.id,
        questionText: q.text,
        questionType: q.type,
        position: qi + 1,
      })
      .returning()
      .all();

    for (const opt of q.options) {
      const [option] = db
        .insert(schema.quizOptions)
        .values({
          questionId: question.id,
          optionText: opt.text,
          isCorrect: opt.correct,
        })
        .returning()
        .all();
      quiz1OptionIds.push({
        questionId: question.id,
        optionId: option.id,
        correct: opt.correct,
      });
    }
  }

  // Quiz 2: Generics Quiz (attached to "Generics Basics", lesson 9 of course 1)
  const [quiz2] = db
    .insert(schema.quizzes)
    .values({
      lessonId: course1LessonIds[8], // "Generics Basics" (module 3, lesson 2)
      title: "Generics Knowledge Check",
      passingScore: 0.6,
    })
    .returning()
    .all();

  const quiz2Questions = [
    {
      text: "What is the primary benefit of generics?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "Code reusability with type safety", correct: true },
        { text: "Faster execution speed", correct: false },
        { text: "Smaller bundle size", correct: false },
        { text: "Better error messages", correct: false },
      ],
    },
    {
      text: "Generic type parameters can be constrained using the 'extends' keyword.",
      type: QuestionType.TrueFalse,
      options: [
        { text: "True", correct: true },
        { text: "False", correct: false },
      ],
    },
  ];

  const quiz2OptionIds: {
    questionId: number;
    optionId: number;
    correct: boolean;
  }[] = [];

  for (let qi = 0; qi < quiz2Questions.length; qi++) {
    const q = quiz2Questions[qi];
    const [question] = db
      .insert(schema.quizQuestions)
      .values({
        quizId: quiz2.id,
        questionText: q.text,
        questionType: q.type,
        position: qi + 1,
      })
      .returning()
      .all();

    for (const opt of q.options) {
      const [option] = db
        .insert(schema.quizOptions)
        .values({
          questionId: question.id,
          optionText: opt.text,
          isCorrect: opt.correct,
        })
        .returning()
        .all();
      quiz2OptionIds.push({
        questionId: question.id,
        optionId: option.id,
        correct: opt.correct,
      });
    }
  }

  // Quiz 3: REST API Basics (attached to "HTTP Methods and Status Codes", lesson index 2 in course 2)
  const [quiz3] = db
    .insert(schema.quizzes)
    .values({
      lessonId: course2LessonIds[2], // "HTTP Methods and Status Codes"
      title: "HTTP Methods Quiz",
      passingScore: 0.7,
    })
    .returning()
    .all();

  const quiz3Questions = [
    {
      text: "Which HTTP method is used to create a new resource?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "POST", correct: true },
        { text: "GET", correct: false },
        { text: "PUT", correct: false },
        { text: "PATCH", correct: false },
      ],
    },
    {
      text: "A 404 status code means the server encountered an internal error.",
      type: QuestionType.TrueFalse,
      options: [
        { text: "True", correct: false },
        { text: "False", correct: true },
      ],
    },
    {
      text: "Which status code indicates successful resource creation?",
      type: QuestionType.MultipleChoice,
      options: [
        { text: "201 Created", correct: true },
        { text: "200 OK", correct: false },
        { text: "204 No Content", correct: false },
        { text: "202 Accepted", correct: false },
      ],
    },
  ];

  const quiz3OptionIds: {
    questionId: number;
    optionId: number;
    correct: boolean;
  }[] = [];

  for (let qi = 0; qi < quiz3Questions.length; qi++) {
    const q = quiz3Questions[qi];
    const [question] = db
      .insert(schema.quizQuestions)
      .values({
        quizId: quiz3.id,
        questionText: q.text,
        questionType: q.type,
        position: qi + 1,
      })
      .returning()
      .all();

    for (const opt of q.options) {
      const [option] = db
        .insert(schema.quizOptions)
        .values({
          questionId: question.id,
          optionText: opt.text,
          isCorrect: opt.correct,
        })
        .returning()
        .all();
      quiz3OptionIds.push({
        questionId: question.id,
        optionId: option.id,
        correct: opt.correct,
      });
    }
  }

  console.log(
    `Created ${countRows(schema.quizzes)} quizzes with questions and options.`
  );

  // ─── Enrollments ───
  // The original cast. Everyone else is enrolled from COHORT further down.
  // - Emma: enrolled in both courses (nearly complete in course 1, mid-way in course 2)
  // - James: enrolled in course 1 only (completed)
  // - Olivia: enrolled in both courses (just started course 1, mid-way in course 2)
  // - Liam: enrolled in course 2 only (just started, abandoned)
  // - Sophia: enrolled in course 1 only (recently enrolled, barely started)

  db.insert(schema.enrollments)
    .values([
      { userId: students[0].id, courseId: course1.id, enrolledAt: daysAgo(50) },
      { userId: students[0].id, courseId: course2.id, enrolledAt: daysAgo(40) },
      {
        userId: students[1].id,
        courseId: course1.id,
        enrolledAt: daysAgo(45),
        completedAt: daysAgo(10),
      },
      { userId: students[2].id, courseId: course1.id, enrolledAt: daysAgo(35) },
      { userId: students[2].id, courseId: course2.id, enrolledAt: daysAgo(31) },
      { userId: students[3].id, courseId: course2.id, enrolledAt: daysAgo(25) },
      { userId: students[4].id, courseId: course1.id, enrolledAt: daysAgo(15) },
    ])
    .run();

  // ─── Course Ratings ───
  // Star ratings from enrolled students only. Not everyone rates.
  // Course 1 averages 4.3 (4 ratings), course 2 averages 4.5 (2 ratings).

  db.insert(schema.courseRatings)
    .values([
      {
        userId: students[0].id,
        courseId: course1.id,
        rating: 5,
        createdAt: daysAgo(20),
        updatedAt: daysAgo(20),
      },
      {
        userId: students[1].id,
        courseId: course1.id,
        rating: 5,
        createdAt: daysAgo(9),
        updatedAt: daysAgo(9),
      },
      {
        userId: students[2].id,
        courseId: course1.id,
        rating: 4,
        createdAt: daysAgo(18),
        updatedAt: daysAgo(18),
      },
      {
        userId: students[4].id,
        courseId: course1.id,
        rating: 3,
        createdAt: daysAgo(5),
        updatedAt: daysAgo(5),
      },
      {
        userId: students[0].id,
        courseId: course2.id,
        rating: 4,
        createdAt: daysAgo(12),
        updatedAt: daysAgo(12),
      },
      {
        userId: students[3].id,
        courseId: course2.id,
        rating: 5,
        createdAt: daysAgo(8),
        updatedAt: daysAgo(8),
      },
    ])
    .run();

  console.log(`Created ${countRows(schema.courseRatings)} course ratings.`);

  // ─── Lesson Comments ───
  // Covers every state the Q&A feature can be in, so the instructor queue and
  // the lesson thread both have something real to render: answered threads,
  // questions still waiting (two of them stale enough to flag), a question only
  // another student replied to (still unanswered), an edited comment, and a
  // deleted question kept as a tombstone because it has a reply.
  // Only enrolled students comment.

  function comment(values: typeof schema.comments.$inferInsert) {
    const [row] = db.insert(schema.comments).values(values).returning().all();
    return row;
  }

  // Answered: student asks, Sarah answers, student confirms.
  const c1q1 = comment({
    lessonId: course1LessonIds[2],
    userId: students[0].id,
    body: "I'm getting `tsc: command not found` when I run the compile step. Did I miss an install somewhere?",
    createdAt: daysAgo(30),
  });
  comment({
    lessonId: course1LessonIds[2],
    userId: instructor1.id,
    parentId: c1q1.id,
    body: "That usually means TypeScript is installed locally but not on your PATH. Two options:\n\n```bash\nnpx tsc --version\n```\n\nor install it globally with `npm i -g typescript`. I'd stick with `npx` — it keeps the version pinned to the project.",
    createdAt: daysAgo(29),
  });
  comment({
    lessonId: course1LessonIds[2],
    userId: students[0].id,
    parentId: c1q1.id,
    body: "`npx` did it. Thank you!",
    createdAt: daysAgo(29),
  });

  // Waiting, and stale enough to flag amber in the queue.
  comment({
    lessonId: course1LessonIds[7],
    userId: students[2].id,
    body: "Why does this fail to infer? I expected `T` to come out as `string`.\n\n```typescript\nfunction first<T>(items: T[]): T {\n  return items[0];\n}\n\nconst x = first([]);\n```",
    createdAt: daysAgo(6),
  });

  // Waiting, but posted today — should look calm in the queue.
  comment({
    lessonId: course1LessonIds[4],
    userId: students[4].id,
    body: "Is there a reason to prefer `interface` over `type` here, or is it purely style?",
    createdAt: daysAgo(1),
  });

  // Another student replied, but no staff has — still counts as unanswered.
  const c1q4 = comment({
    lessonId: course1LessonIds[3],
    userId: students[1].id,
    body: "Does strict mode change anything about how this example behaves?",
    createdAt: daysAgo(4),
  });
  comment({
    lessonId: course1LessonIds[3],
    userId: students[0].id,
    parentId: c1q4.id,
    body: "I think it only affects the null checks, but I'd like a second opinion too.",
    createdAt: daysAgo(4),
  });

  // Edited by its author — renders an "(edited)" marker.
  const c1q5 = comment({
    lessonId: course1LessonIds[0],
    userId: students[1].id,
    body: "Coming from JavaScript, how much of this will feel familiar? (Edited to add: I've used JSDoc types before.)",
    createdAt: daysAgo(40),
    editedAt: daysAgo(39),
  });
  comment({
    lessonId: course1LessonIds[0],
    userId: instructor1.id,
    parentId: c1q5.id,
    body: "Most of it. If you've written JSDoc types you already understand the mental model — the syntax is just less noisy.",
    createdAt: daysAgo(39),
  });

  // Deleted question that keeps its reply — renders as a tombstone.
  const c1q6 = comment({
    lessonId: course1LessonIds[1],
    userId: students[4].id,
    body: "Posted this on the wrong lesson, sorry!",
    createdAt: daysAgo(12),
    deletedAt: daysAgo(12),
  });
  comment({
    lessonId: course1LessonIds[1],
    userId: instructor1.id,
    parentId: c1q6.id,
    body: "No problem at all — asked and answered over on the generics lesson.",
    createdAt: daysAgo(12),
  });

  // Course 2: waiting a long time.
  comment({
    lessonId: course2LessonIds[2],
    userId: students[3].id,
    body: "When would you return a 422 instead of a 400? The distinction still isn't clicking for me.",
    createdAt: daysAgo(9),
  });

  // Course 2: answered by an admin rather than the owning instructor.
  const c2q2 = comment({
    lessonId: course2LessonIds[0],
    userId: students[2].id,
    body: "Are the example requests in this lesson hitting a real API, or is it all mocked?",
    createdAt: daysAgo(14),
  });
  comment({
    lessonId: course2LessonIds[0],
    userId: admin.id,
    parentId: c2q2.id,
    body: "All mocked — nothing leaves your machine. The repo linked on the lesson has the fixtures.",
    createdAt: daysAgo(13),
  });

  // An instructor's own top-level post never queues up as work for themselves.
  comment({
    lessonId: course2LessonIds[1],
    userId: instructor2.id,
    body: "Heads up: the status code table was updated this week to include 418. Refresh if you cached the old one.",
    createdAt: daysAgo(7),
  });

  console.log(`Created ${countRows(schema.comments)} lesson comments.`);

  // ─── Lesson Progress ───

  // Helper to mark lessons as complete
  function markComplete(
    userId: number,
    lessonId: number,
    daysAgoCompleted: number
  ) {
    db.insert(schema.lessonProgress)
      .values({
        userId,
        lessonId,
        status: LessonProgressStatus.Completed,
        completedAt: daysAgo(daysAgoCompleted),
      })
      .run();
  }

  function markInProgress(userId: number, lessonId: number) {
    db.insert(schema.lessonProgress)
      .values({
        userId,
        lessonId,
        status: LessonProgressStatus.InProgress,
      })
      .run();
  }

  // Emma (students[0]) — nearly complete in course 1 (17 of 19 lessons done)
  for (let i = 0; i < 17; i++) {
    markComplete(students[0].id, course1LessonIds[i], 50 - i);
  }
  markInProgress(students[0].id, course1LessonIds[17]);

  // Emma — mid-way through course 2 (10 of 20 lessons done)
  for (let i = 0; i < 10; i++) {
    markComplete(students[0].id, course2LessonIds[i], 40 - i);
  }
  markInProgress(students[0].id, course2LessonIds[10]);

  // James (students[1]) — completed all of course 1
  for (let i = 0; i < course1LessonIds.length; i++) {
    markComplete(students[1].id, course1LessonIds[i], 45 - i);
  }

  // Olivia (students[2]) — just started course 1 (3 lessons done)
  for (let i = 0; i < 3; i++) {
    markComplete(students[2].id, course1LessonIds[i], 30 - i);
  }
  markInProgress(students[2].id, course1LessonIds[3]);

  // Olivia — mid-way through course 2 (8 lessons done)
  for (let i = 0; i < 8; i++) {
    markComplete(students[2].id, course2LessonIds[i], 28 - i);
  }

  // Liam (students[3]) — just started course 2, abandoned (2 lessons done)
  for (let i = 0; i < 2; i++) {
    markComplete(students[3].id, course2LessonIds[i], 22 - i);
  }

  // Sophia (students[4]) — barely started course 1 (1 lesson done)
  markComplete(students[4].id, course1LessonIds[0], 12);
  markInProgress(students[4].id, course1LessonIds[1]);

  // ─── Quiz Attempts ───

  // Helper to record a quiz attempt with answers
  function recordQuizAttempt(
    userId: number,
    quizId: number,
    optionIds: { questionId: number; optionId: number; correct: boolean }[],
    selectedCorrectIndices: number[], // which questions (0-based) the student got right
    attemptDaysAgo: number
  ) {
    const totalQuestions = new Set(optionIds.map((o) => o.questionId)).size;
    const correctCount = selectedCorrectIndices.length;
    const score = correctCount / totalQuestions;

    // Same threshold as computeResult in quizScoringService, which ignores the
    // quiz's own passingScore.
    const passed = score > 0.7;

    const [attempt] = db
      .insert(schema.quizAttempts)
      .values({
        userId,
        quizId,
        score,
        passed,
        attemptedAt: daysAgo(attemptDaysAgo),
      })
      .returning()
      .all();

    // Build answer selections
    const questionIds = [...new Set(optionIds.map((o) => o.questionId))];
    for (let qi = 0; qi < questionIds.length; qi++) {
      const qId = questionIds[qi];
      const qOptions = optionIds.filter((o) => o.questionId === qId);
      let selectedOption: (typeof qOptions)[0];

      if (selectedCorrectIndices.includes(qi)) {
        // Pick correct answer
        selectedOption = qOptions.find((o) => o.correct)!;
      } else {
        // Pick wrong answer
        selectedOption = qOptions.find((o) => !o.correct)!;
      }

      db.insert(schema.quizAnswers)
        .values({
          attemptId: attempt.id,
          questionId: qId,
          selectedOptionId: selectedOption.optionId,
        })
        .run();
    }
  }

  // Emma — passed quiz 1 (3/3 correct)
  recordQuizAttempt(students[0].id, quiz1.id, quiz1OptionIds, [0, 1, 2], 35);

  // Emma — passed quiz 2 (2/2 correct)
  recordQuizAttempt(students[0].id, quiz2.id, quiz2OptionIds, [0, 1], 30);

  // Emma — passed quiz 3 (2/3 correct, just barely at 67% with 70% passing = fail, then retake)
  recordQuizAttempt(students[0].id, quiz3.id, quiz3OptionIds, [0, 2], 28);
  // Retake — all correct
  recordQuizAttempt(students[0].id, quiz3.id, quiz3OptionIds, [0, 1, 2], 27);

  // James — passed quiz 1 (3/3 correct)
  recordQuizAttempt(students[1].id, quiz1.id, quiz1OptionIds, [0, 1, 2], 40);

  // James — passed quiz 2 (2/2 correct)
  recordQuizAttempt(students[1].id, quiz2.id, quiz2OptionIds, [0, 1], 35);

  // Olivia — failed quiz 1 first attempt (1/3 correct), then passed on retry (3/3)
  recordQuizAttempt(students[2].id, quiz1.id, quiz1OptionIds, [0], 25);
  recordQuizAttempt(students[2].id, quiz1.id, quiz1OptionIds, [0, 1, 2], 24);

  // Olivia — passed quiz 3 (3/3 correct)
  recordQuizAttempt(students[2].id, quiz3.id, quiz3OptionIds, [0, 1, 2], 20);

  // Sophia — failed quiz 1 (1/3 correct, hasn't retaken yet)
  recordQuizAttempt(students[4].id, quiz1.id, quiz1OptionIds, [1], 10);

  // ─── Video Watch Events ───
  // Mirrors app/components/youtube-player.tsx, which only ever sends "play",
  // "progress" (every 10 seconds while playing), "pause" and "ended". Seeking
  // has no event of its own: it shows up as the next "play" position.

  function watchVideo(
    userId: number,
    lessonId: number,
    fromSeconds: number,
    toSeconds: number,
    lastEvent: "pause" | "ended",
    startedDaysAgo: number
  ) {
    const events = [{ eventType: "play", positionSeconds: fromSeconds }];
    for (
      let position = fromSeconds + HEARTBEAT_SECONDS;
      position < toSeconds;
      position += HEARTBEAT_SECONDS
    ) {
      events.push({ eventType: "progress", positionSeconds: position });
    }
    events.push({ eventType: lastEvent, positionSeconds: toSeconds });

    db.insert(schema.videoWatchEvents)
      .values(
        events.map((event) => ({
          userId,
          lessonId,
          ...event,
          createdAt: daysAgo(
            startedDaysAgo -
              (event.positionSeconds - fromSeconds) / SECONDS_PER_DAY
          ),
        }))
      )
      .run();
  }

  // Emma watched course 1 lesson 1 (8 min video) over two days
  watchVideo(students[0].id, course1LessonIds[0], 0, 180, "pause", 50);
  watchVideo(students[0].id, course1LessonIds[0], 180, 480, "ended", 49);

  // James watched course 1 lesson 1 in one sitting
  watchVideo(students[1].id, course1LessonIds[0], 0, 480, "ended", 45);

  // Liam started course 2 lesson 1, came back, rewound, and stopped mid-way
  watchVideo(students[3].id, course2LessonIds[0], 0, 300, "pause", 22);
  watchVideo(students[3].id, course2LessonIds[0], 150, 360, "pause", 21);

  // ─── Purchases ───
  // Individual purchases for enrolled students

  db.insert(schema.purchases)
    .values({
      userId: students[0].id, // Emma — bought course 1 individually
      courseId: course1.id,
      amountPaid: 4999,
      country: "US",
      createdAt: daysAgo(50),
    })
    .run();

  db.insert(schema.purchases)
    .values({
      userId: students[0].id, // Emma — bought course 2 individually
      courseId: course2.id,
      amountPaid: 5999,
      country: "US",
      createdAt: daysAgo(40),
    })
    .run();

  db.insert(schema.purchases)
    .values({
      userId: students[1].id, // James — bought course 1 with PPP discount (India)
      courseId: course1.id,
      amountPaid: 2500,
      country: "IN",
      createdAt: daysAgo(45),
    })
    .run();

  db.insert(schema.purchases)
    .values({
      userId: students[2].id, // Olivia — bought course 1 individually
      courseId: course1.id,
      amountPaid: 4999,
      country: "US",
      createdAt: daysAgo(35),
    })
    .run();

  db.insert(schema.purchases)
    .values({
      userId: students[4].id, // Sophia — bought course 1 individually
      courseId: course1.id,
      amountPaid: 4999,
      country: "US",
      createdAt: daysAgo(15),
    })
    .run();

  // ─── Teams, Team Members, and Coupons ───
  // Bossy McBossface bought 5 team seats for course 2; Olivia and Liam redeemed
  // coupons. Bought 33 days ago, clear of the edge of the 30-day range.

  const [team1] = db
    .insert(schema.teams)
    .values({ createdAt: daysAgo(33) })
    .returning()
    .all();

  db.insert(schema.teamMembers)
    .values({
      teamId: team1.id,
      userId: bossy.id,
      role: TeamMemberRole.Admin,
      createdAt: daysAgo(33),
    })
    .run();

  // Team purchase by Bossy McBossface for course 2 (5 seats)
  const [teamPurchase] = db
    .insert(schema.purchases)
    .values({
      userId: bossy.id,
      courseId: course2.id,
      amountPaid: 5999 * 5,
      country: "US",
      createdAt: daysAgo(33),
    })
    .returning()
    .all();

  // Generate 5 coupons for the team purchase
  const couponCodes = [
    "TEAM-NODEJS-A1B2C3",
    "TEAM-NODEJS-D4E5F6",
    "TEAM-NODEJS-G7H8I9",
    "TEAM-NODEJS-J0K1L2",
    "TEAM-NODEJS-M3N4O5",
  ];

  const seededCoupons = db
    .insert(schema.coupons)
    .values(
      couponCodes.map((code) => ({
        teamId: team1.id,
        courseId: course2.id,
        code,
        purchaseId: teamPurchase.id,
        createdAt: daysAgo(33),
      }))
    )
    .returning()
    .all();

  // Redeem 2 coupons: Olivia (students[2]) and Liam (students[3])
  // Olivia already has an enrollment for course 2 from the enrollments section above
  db.update(schema.coupons)
    .set({
      redeemedByUserId: students[2].id,
      redeemedAt: daysAgo(31),
    })
    .where(eq(schema.coupons.id, seededCoupons[0].id))
    .run();

  // Liam already has an enrollment for course 2 from the enrollments section above
  db.update(schema.coupons)
    .set({
      redeemedByUserId: students[3].id,
      redeemedAt: daysAgo(25),
    })
    .where(eq(schema.coupons.id, seededCoupons[1].id))
    .run();

  // ─── Cohort: Team Purchases ───

  const countryByStudent = new Map(
    NEW_STUDENTS.map((s) => [s.name, s.country])
  );
  // The original cast members who also appear in COHORT.
  countryByStudent.set("Emma Wilson", "US");
  countryByStudent.set("James Park", "IN");

  const userIdByName = new Map(
    [...students, ...newStudents].map((u) => [u.name, u.id])
  );

  function lookUp<K, V>(map: Map<K, V>, key: K): V {
    const value = map.get(key);
    if (value === undefined) throw new Error(`Seed data has no "${key}"`);
    return value;
  }

  const cohortCourses = {
    typescript: { course: course1, lessons: course1Lessons },
    api: { course: course2, lessons: course2Lessons },
    react: { course: course3, lessons: course3Lessons },
  };

  const teamIdByBuyer = new Map<string, number>();
  const unredeemedSeats = new Map<string, { id: number; country: string }[]>();

  for (const teamSeed of TEAM_PURCHASES) {
    const { course } = cohortCourses[teamSeed.course];
    const buyerId = lookUp(userIdByName, teamSeed.buyer);
    const country = lookUp(countryByStudent, teamSeed.buyer);
    const createdAt = daysAgo(teamSeed.daysAgo);

    let teamId = teamIdByBuyer.get(teamSeed.buyer);
    if (teamId === undefined) {
      teamId = db
        .insert(schema.teams)
        .values({ createdAt })
        .returning()
        .get().id;
      db.insert(schema.teamMembers)
        .values({
          teamId,
          userId: buyerId,
          role: TeamMemberRole.Admin,
          createdAt,
        })
        .run();
      teamIdByBuyer.set(teamSeed.buyer, teamId);
    }

    const purchase = db
      .insert(schema.purchases)
      .values({
        userId: buyerId,
        courseId: course.id,
        amountPaid: calculatePppPrice(course.price, country) * teamSeed.seats,
        country,
        createdAt,
      })
      .returning()
      .get();

    const seats: { id: number; country: string }[] = [];
    for (let seat = 1; seat <= teamSeed.seats; seat++) {
      const coupon = db
        .insert(schema.coupons)
        .values({
          teamId,
          courseId: course.id,
          code: `${teamSeed.code}-${seat}`,
          purchaseId: purchase.id,
          createdAt,
        })
        .returning()
        .get();
      seats.push({ id: coupon.id, country });
    }
    unredeemedSeats.set(teamSeed.code, seats);
  }

  // ─── Cohort: Purchases, Enrollments, Progress, Quizzes, Video ───

  const quizByLessonId = new Map([
    [quiz1.lessonId, { quiz: quiz1, optionIds: quiz1OptionIds }],
    [quiz2.lessonId, { quiz: quiz2, optionIds: quiz2OptionIds }],
    [quiz3.lessonId, { quiz: quiz3, optionIds: quiz3OptionIds }],
  ]);
  let quizTakers = 0;

  // Oldest first: the dashboard treats the highest progress id as most recent.
  const cohortByDate = [...COHORT].sort((a, b) => b.daysAgo - a.daysAgo);

  for (const entry of cohortByDate) {
    const { course, lessons } = cohortCourses[entry.course];
    const userId = lookUp(userIdByName, entry.student);
    const country = lookUp(countryByStudent, entry.student);
    const enrolledAt = daysAgo(entry.daysAgo);

    if (entry.seatFrom) {
      const seat = lookUp(unredeemedSeats, entry.seatFrom).shift();
      // redeemCoupon would reject both of these.
      if (!seat) throw new Error(`No seats left on ${entry.seatFrom}`);
      if (seat.country !== country) {
        throw new Error(`${entry.student} is not in the buyer's country`);
      }
      db.update(schema.coupons)
        .set({ redeemedByUserId: userId, redeemedAt: enrolledAt })
        .where(eq(schema.coupons.id, seat.id))
        .run();
    } else {
      db.insert(schema.purchases)
        .values({
          userId,
          courseId: course.id,
          amountPaid: calculatePppPrice(course.price, country),
          country,
          createdAt: enrolledAt,
        })
        .run();
    }

    // Roughly a lesson a day, squeezed for recent students so that nothing
    // lands in the future.
    const daysPerLesson = Math.min(1.2, entry.daysAgo / (entry.reached + 2));
    const lessonDaysAgo = (lessonNumber: number) =>
      entry.daysAgo - lessonNumber * daysPerLesson;

    db.insert(schema.enrollments)
      .values({
        userId,
        courseId: course.id,
        enrolledAt,
        completedAt: entry.markedFinished
          ? daysAgo(lessonDaysAgo(entry.reached))
          : null,
      })
      .run();

    for (let number = 1; number <= entry.reached; number++) {
      if (entry.skipped?.includes(number)) continue;

      const lesson = lessons[number - 1];
      const at = lessonDaysAgo(number);

      if (entry.stillOnLast && number === entry.reached) {
        markInProgress(userId, lesson.id);
        if (lesson.hasVideo) {
          const stoppedAt = Math.round(lesson.durationSeconds * 0.4);
          watchVideo(userId, lesson.id, 0, stoppedAt, "pause", at);
        }
        continue;
      }

      markComplete(userId, lesson.id, at);

      // Full viewings are only recorded for the first lesson, to keep the
      // number of heartbeat rows reasonable.
      if (number === 1 && lesson.hasVideo) {
        const startedDaysAgo = at + lesson.durationSeconds / SECONDS_PER_DAY;
        watchVideo(
          userId,
          lesson.id,
          0,
          lesson.durationSeconds,
          "ended",
          startedDaysAgo
        );
      }

      const lessonQuiz = quizByLessonId.get(lesson.id);
      if (lessonQuiz) {
        const { quiz, optionIds } = lessonQuiz;
        const questionCount = new Set(optionIds.map((o) => o.questionId)).size;
        const everyQuestion = [...Array(questionCount).keys()];
        const outcomes = QUIZ_OUTCOMES[quizTakers++ % QUIZ_OUTCOMES.length];

        // Attempts follow the lesson, about half an hour apart.
        outcomes.forEach((outcome, attempt) => {
          recordQuizAttempt(
            userId,
            quiz.id,
            optionIds,
            outcome === "pass" ? everyQuestion : [0],
            at - (attempt + 1) * 0.02
          );
        });
      }
    }
  }

  // ─── Summary ───

  console.log("\n✓ Seed complete!");
  const summary: [string, SQLiteTable][] = [
    ["Users", schema.users],
    ["Categories", schema.categories],
    ["Courses", schema.courses],
    ["Modules", schema.modules],
    ["Lessons", schema.lessons],
    ["Quizzes", schema.quizzes],
    ["Quiz attempts", schema.quizAttempts],
    ["Enrollments", schema.enrollments],
    ["Lesson progress", schema.lessonProgress],
    ["Course ratings", schema.courseRatings],
    ["Lesson comments", schema.comments],
    ["Purchases", schema.purchases],
    ["Teams", schema.teams],
    ["Coupons", schema.coupons],
    ["Video watch events", schema.videoWatchEvents],
  ];
  for (const [label, table] of summary) {
    console.log(`  ${label}: ${countRows(table)}`);
  }
}

seed().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
