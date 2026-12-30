// Analytics constants live here rather than in analyticsService so that client
// components can import them without pulling the database driver into the
// browser bundle.

/** The platform's cut of every sale, as a whole percentage. Display only. */
export const PLATFORM_FEE_PERCENT = 20;

export const ANALYTICS_RANGES = ["7d", "30d", "90d", "all"] as const;

export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

/** How much time one point on the revenue chart covers. */
export type RevenueGranularity = "day" | "month";
