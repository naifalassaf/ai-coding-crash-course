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
  getRevenueOverTime,
  getRevenueSummary,
  hasPublishedCourse,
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
    { name: "description", content: "See how much your courses have earned" },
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
    hasPublishedCourse: hasPublishedCourse(instructorId),
    summary: getRevenueSummary(instructorId, range),
    revenue: getRevenueOverTime(instructorId, range),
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
          ) : loaderData.hasPublishedCourse ? (
            <Overview {...loaderData} />
          ) : (
            <NoPublishedCourses isAdmin={isAdmin} />
          )}
        </TabsContent>
        <TabsContent value="course">
          {loaderData.hasPublishedCourse ? (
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

function Overview({
  range,
  summary,
  revenue,
}: Pick<Route.ComponentProps["loaderData"], "range" | "summary" | "revenue">) {
  return (
    <div className="space-y-6">
      <div className="grid gap-6 sm:grid-cols-3">
        <Figure
          label="Gross revenue"
          cents={summary.gross}
          description="Everything buyers paid"
        />
        <Figure
          label={`Platform fee (${PLATFORM_FEE_PERCENT}%)`}
          cents={summary.fee}
          description="Cadence's share of gross revenue"
        />
        <Figure
          label="Net earnings"
          cents={summary.net}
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
                  : "Try a longer range to see earlier sales."
              }
            />
          ) : (
            <RevenueChart {...revenue} />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Figure({
  label,
  cents,
  description,
}: {
  label: string;
  cents: number;
  description: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl">{formatMoney(cents)}</CardTitle>
        <p className="text-xs text-muted-foreground">{description}</p>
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
        {Array.from({ length: 3 }).map((_, i) => (
          <Card key={i}>
            <CardHeader>
              <Skeleton className="h-5 w-28" />
              <Skeleton className="h-8 w-36" />
              <Skeleton className="h-4 w-44" />
            </CardHeader>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-5 w-48" />
        </CardHeader>
        <CardContent>
          <Skeleton className="h-72 w-full" />
        </CardContent>
      </Card>
    </div>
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
