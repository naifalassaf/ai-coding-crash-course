import type { ReactNode } from "react";
import {
  Link,
  data,
  isRouteErrorResponse,
  useNavigation,
  useSearchParams,
} from "react-router";
import type { Route } from "./+types/instructor.analytics";
import { requireInstructorOrAdmin } from "~/lib/access.server";
import {
  getAudienceCounts,
  getCourseRatings,
  getRevenueOverTime,
  getRevenueSummary,
  getTopBuyers,
  getUnansweredQuestionCount,
  getUnredeemedSeatCount,
  hasAnalytics,
} from "~/services/analyticsService";
import { getUsersByRole } from "~/services/userService";
import { UserRole } from "~/db/schema";
import {
  ANALYTICS_RANGES,
  PLATFORM_FEE_PERCENT,
  type AnalyticsRange,
} from "~/lib/analytics";
import { cn, formatMoney } from "~/lib/utils";
import { RevenueChart } from "~/components/revenue-chart";
import { StarRating } from "~/components/star-rating";
import { Button } from "~/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "~/components/ui/card";
import { Skeleton } from "~/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { AlertTriangle, BarChart3, GraduationCap } from "lucide-react";

// ─── Instructor Analytics ───
// Tab, range and selected instructor all live in the URL, so any view can be
// bookmarked or shared. All figures come ready-made from analyticsService.

const DEFAULT_RANGE: AnalyticsRange = "30d";

const RANGE_LABELS: Record<AnalyticsRange, string> = {
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
  all: "All time",
};

const TABS = ["overview", "course"] as const;
type AnalyticsTab = (typeof TABS)[number];

function parseTab(value: string | null): AnalyticsTab {
  return TABS.find((tab) => tab === value) ?? "overview";
}

function parseRange(value: string | null): AnalyticsRange {
  return ANALYTICS_RANGES.find((range) => range === value) ?? DEFAULT_RANGE;
}

export function meta() {
  return [
    { title: "Analytics — Cadence" },
    { name: "description", content: "See how your courses are doing" },
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  const { userId, isAdmin } = await requireInstructorOrAdmin(request);
  const params = new URL(request.url).searchParams;

  // Only admins get to choose. For an instructor the param is ignored outright.
  const instructors = isAdmin
    ? getUsersByRole(UserRole.Instructor).map(({ id, name }) => ({ id, name }))
    : [];
  let instructorId: number | null = userId;
  if (isAdmin) {
    const requested = params.get("instructor");
    instructorId = requested ? Number(requested) : null;
    if (
      instructorId !== null &&
      !instructors.some(({ id }) => id === instructorId)
    ) {
      throw data("Instructor not found.", { status: 404 });
    }
  }

  const range = parseRange(params.get("range"));

  return {
    tab: parseTab(params.get("tab")),
    range,
    isAdmin,
    instructors,
    instructorId,
    hasAnalytics: hasAnalytics(instructorId),
    summary: getRevenueSummary(instructorId, range),
    revenue: getRevenueOverTime(instructorId, range),
    audience: getAudienceCounts(instructorId, range),
    topBuyers: getTopBuyers(instructorId, range),
    unansweredQuestions: getUnansweredQuestionCount(instructorId),
    unredeemedSeats: getUnredeemedSeatCount(instructorId),
    ratings: getCourseRatings(instructorId),
  };
}

export default function InstructorAnalytics({
  loaderData,
}: Route.ComponentProps) {
  const { tab, range, isAdmin, instructors, instructorId } = loaderData;
  const [, setSearchParams] = useSearchParams();
  const navigation = useNavigation();
  const isLoading =
    navigation.state === "loading" &&
    navigation.location.pathname === "/instructor/analytics";

  function setParam(name: string, value: string) {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { preventScrollReset: true }
    );
  }

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <div className="mb-8">
        <h1 className="text-3xl font-bold">Analytics</h1>
        <p className="mt-1 text-muted-foreground">
          {isAdmin
            ? "How courses are doing, for one instructor or the whole platform"
            : "How your courses are doing"}
        </p>
      </div>

      <Tabs
        value={tab}
        onValueChange={(value) => setParam("tab", value)}
        className="gap-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="course">Course detail</TabsTrigger>
          </TabsList>

          <div className="flex flex-wrap items-center gap-3">
            <div
              role="group"
              aria-label="Time range"
              className="inline-flex h-9 items-center rounded-lg border p-1"
            >
              {ANALYTICS_RANGES.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={option === range}
                  onClick={() => setParam("range", option)}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-sm font-medium transition-colors",
                    option === range
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {RANGE_LABELS[option]}
                </button>
              ))}
            </div>

            {isAdmin && (
              <select
                aria-label="Instructor"
                value={instructorId ?? ""}
                onChange={(event) => setParam("instructor", event.target.value)}
                className="h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">All instructors</option>
                {instructors.map((instructor) => (
                  <option key={instructor.id} value={instructor.id}>
                    {instructor.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <TabsContent value="overview">
          {isLoading ? (
            <OverviewSkeleton />
          ) : loaderData.hasAnalytics ? (
            <Overview {...loaderData} />
          ) : (
            <NoPublishedCourses isAdmin={isAdmin} />
          )}
        </TabsContent>
        <TabsContent value="course">
          {loaderData.hasAnalytics ? (
            <EmptyPanel
              title="Course detail is coming soon"
              message="Student progress, lesson drop-off and quiz results for a single course will appear here."
            />
          ) : (
            <NoPublishedCourses isAdmin={isAdmin} />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

type LoaderData = Route.ComponentProps["loaderData"];

function Overview({
  range,
  summary,
  revenue,
  audience,
  topBuyers,
  unansweredQuestions,
  unredeemedSeats,
  ratings,
  isAdmin,
  instructorId,
}: LoaderData) {
  const inRange = range === "all" ? "" : " in this time range";

  return (
    <div className="space-y-6">
      <div className="grid gap-6 sm:grid-cols-3">
        <Figure
          label="Gross revenue"
          value={formatMoney(summary.gross)}
          description="Everything buyers paid"
        />
        <Figure
          label={`Platform fee (${PLATFORM_FEE_PERCENT}%)`}
          value={formatMoney(summary.fee)}
          description="Cadence's share of gross revenue"
        />
        <Figure
          label="Net earnings"
          value={formatMoney(summary.net)}
          description="Gross minus the platform fee. Not a payout."
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Revenue over time</CardTitle>
          <CardDescription>
            Gross revenue per {revenue.granularity} (UTC)
          </CardDescription>
        </CardHeader>
        <CardContent>
          {revenue.points.length === 0 ? (
            <EmptyPanel
              title={
                range === "all" ? "No sales yet" : "No sales in this time range"
              }
              message={
                range === "all"
                  ? "Revenue will be charted here once a course sells."
                  : "If anything sold earlier, a longer range will show it."
              }
            />
          ) : (
            <RevenueChart {...revenue} />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 sm:grid-cols-2">
        <Figure
          label="Buyers"
          value={audience.buyers}
          description={
            audience.buyers === 0
              ? `Nobody has bought a course${inRange}`
              : `People who bought a course${inRange}. A team purchase is one buyer.`
          }
        />
        <Figure
          label="Students"
          value={audience.students}
          description={
            audience.students === 0
              ? `Nobody has enrolled${inRange}`
              : `People who enrolled${inRange}, including through a team seat`
          }
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Top buyers</CardTitle>
          <CardDescription>
            Up to 10 biggest buyers by total spend. Spend and team seats are
            from purchases{range === "all" ? " of all time" : inRange}.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {topBuyers.length === 0 ? (
            <EmptyPanel
              title={`No buyers${range === "all" ? " yet" : inRange}`}
              message={
                range === "all"
                  ? "Your biggest customers will be ranked here once a course sells."
                  : "If anyone bought earlier, a longer range will show them."
              }
            />
          ) : (
            <TopBuyers buyers={topBuyers} />
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 sm:grid-cols-2">
        <Figure
          label="Unanswered questions (all time)"
          value={unansweredQuestions}
          description={
            unansweredQuestions === 0
              ? "No student is waiting for an answer"
              : "Student questions without a reply from the instructor or an admin"
          }
        >
          <Link
            to="/instructor/questions"
            className="text-sm font-medium underline-offset-4 hover:underline"
          >
            {/* The queue has no instructor filter, so an admin sees them all. */}
            {isAdmin && instructorId !== null
              ? "Open the queue for all instructors"
              : "Open the questions queue"}
          </Link>
        </Figure>
        <Figure
          label="Unredeemed team seats (all time)"
          value={unredeemedSeats}
          description={
            unredeemedSeats === 0
              ? "No team seats are waiting to be redeemed"
              : "Seats that were paid for but nobody has signed up with"
          }
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Course ratings (all time)</CardTitle>
          <CardDescription>
            Average stars and number of ratings for each rated course
          </CardDescription>
        </CardHeader>
        <CardContent>
          {ratings.length === 0 ? (
            <EmptyPanel
              title="No ratings yet"
              message="Courses will be listed here once students rate them."
            />
          ) : (
            <ul className="divide-y">
              {ratings.map((course) => (
                <li
                  key={course.courseId}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0"
                >
                  <span className="text-sm font-medium">{course.title}</span>
                  <StarRating
                    average={course.average}
                    count={course.count}
                    size="md"
                  />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function TopBuyers({ buyers }: { buyers: LoaderData["topBuyers"] }) {
  const heading =
    "px-4 py-3 text-xs font-medium uppercase tracking-wider text-muted-foreground";

  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead>
          <tr className="border-b border-border bg-muted/50">
            <th className={cn(heading, "text-left")}>Rank</th>
            <th className={cn(heading, "text-left")}>Buyer</th>
            <th className={cn(heading, "text-left")}>Team seats</th>
            <th className={cn(heading, "text-right")}>Total spend</th>
          </tr>
        </thead>
        <tbody>
          {buyers.map((buyer, index) => (
            <tr
              key={buyer.userId}
              className="border-b border-border last:border-0"
            >
              <td className="px-4 py-3 text-sm text-muted-foreground">
                {index + 1}
              </td>
              <td className="px-4 py-3">
                <p className="text-sm font-medium">{buyer.name}</p>
                <p className="text-xs text-muted-foreground">{buyer.email}</p>
              </td>
              <td className="px-4 py-3 text-sm">
                {buyer.teamSeats > 0 ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-accent px-2.5 py-0.5 text-xs font-medium text-accent-foreground">
                      Team · {buyer.teamSeats}{" "}
                      {buyer.teamSeats === 1 ? "seat" : "seats"}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {buyer.unredeemedSeats} unredeemed
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </td>
              <td className="px-4 py-3 text-right text-sm font-medium tabular-nums">
                {formatMoney(buyer.spent)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Figure({
  label,
  value,
  description,
  children,
}: {
  label: string;
  value: string | number;
  description: string;
  children?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl">{value}</CardTitle>
        <p className="text-xs text-muted-foreground">{description}</p>
        {children}
      </CardHeader>
    </Card>
  );
}

function EmptyPanel({ title, message }: { title: string; message: string }) {
  return (
    <div className="flex min-h-72 flex-col items-center justify-center text-center">
      <BarChart3 className="mb-4 size-12 text-muted-foreground/50" />
      <h2 className="text-lg font-medium">{title}</h2>
      <p className="mt-1 max-w-md text-sm text-muted-foreground">{message}</p>
    </div>
  );
}

function NoPublishedCourses({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <GraduationCap className="mb-4 size-12 text-muted-foreground/50" />
      <h2 className="text-lg font-medium">
        {isAdmin ? "No published courses" : "Publish your first course"}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {isAdmin
          ? "Analytics will appear here once a course is published."
          : "Your analytics will appear here once you have a published course."}
      </p>
      {/* /instructor is instructor-only, so admins don't get the link. */}
      {!isAdmin && (
        <Link to="/instructor" className="mt-4">
          <Button>Go to My Courses</Button>
        </Link>
      )}
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-6">
      <div className="grid gap-6 sm:grid-cols-3">
        <FigureSkeletons count={3} />
      </div>
      <PanelSkeleton className="h-72" />
      <div className="grid gap-6 sm:grid-cols-2">
        <FigureSkeletons count={2} />
      </div>
      <PanelSkeleton className="h-96" />
      <div className="grid gap-6 sm:grid-cols-2">
        <FigureSkeletons count={2} />
      </div>
      <PanelSkeleton className="h-32" />
    </div>
  );
}

function FigureSkeletons({ count }: { count: number }) {
  return Array.from({ length: count }).map((_, i) => (
    <Card key={i}>
      <CardHeader>
        <Skeleton className="h-5 w-28" />
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-4 w-44" />
      </CardHeader>
    </Card>
  ));
}

function PanelSkeleton({ className }: { className: string }) {
  return (
    <Card>
      <CardHeader>
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-5 w-48" />
      </CardHeader>
      <CardContent>
        <Skeleton className={cn("w-full", className)} />
      </CardContent>
    </Card>
  );
}

export function HydrateFallback() {
  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <div className="mb-8">
        <Skeleton className="h-9 w-40" />
        <Skeleton className="mt-1 h-6 w-72" />
      </div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-9 w-72" />
      </div>
      <OverviewSkeleton />
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading your analytics.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
      message =
        typeof error.data === "string"
          ? error.data
          : "Please select a user from the DevUI panel.";
    } else if (error.status === 403) {
      title = "Not allowed";
      message =
        typeof error.data === "string"
          ? error.data
          : "You don't have access to this page.";
    } else {
      title = `Error ${error.status}`;
      message = typeof error.data === "string" ? error.data : error.statusText;
    }
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <Link to="/courses">
          <Button>Browse Courses</Button>
        </Link>
      </div>
    </div>
  );
}
