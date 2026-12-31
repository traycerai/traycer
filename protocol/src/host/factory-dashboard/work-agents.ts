import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { FACTORY_METRICS_WINDOW_DAYS_MAX } from "@traycer/protocol/host/factory-dashboard/schemas";
import { usageSummaryWindowBoundsSchema } from "@traycer/protocol/host/usage-analytics/schemas";

/**
 * `host.work.agents@1.0`: the task's bots and threads with their work and
 * usage, behind the ready-made `agents` list. A worker counts into its bot or
 * thread, as Usage counts it. Work comes from the ledger and usage from the
 * usage summary, so a row agrees with both; cost per delivery is `costUsd`
 * over `delivered`.
 *
 * Ids only: a name is drawn with `epic.getChatTitle`, which applies the
 * viewer's chat visibility.
 */

const nonNegativeIntSchema = lazySchema(() => z.number().int().nonnegative());

/**
 * The trailing `windowDays` local days in `timezone`. With `window: "epic"`
 * usage covers the whole task and work the trailing `windowDays`, which the
 * caller sets to the task's age, capped.
 */
export const hostWorkAgentsRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191),
      timezone: z.string().min(1).max(100),
      windowDays: z.number().int().min(1).max(FACTORY_METRICS_WINDOW_DAYS_MAX),
      window: z.literal("epic").nullable(),
    })
    .strict(),
);
export type HostWorkAgentsRequest = z.infer<typeof hostWorkAgentsRequestSchema>;

/**
 * Work and usage of one agent, or of all of them. Open defects are of any
 * age; revised counts items delivered in the period that were revised at
 * least once. `costUsd` is model cost alone, null where the viewer may not
 * read this usage; `costByDay` is then null too.
 */
function agentFigures() {
  return {
    delivered: nonNegativeIntSchema,
    revised: nonNegativeIntSchema,
    openDefects: nonNegativeIntSchema,
    turns: nonNegativeIntSchema,
    tokens: nonNegativeIntSchema,
    costUsd: z.number().finite().nonnegative().nullable(),
    /** Days with cost, ascending. */
    costByDay: z
      .array(
        z.object({
          day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          costUsd: z.number().finite().nonnegative(),
        }),
      )
      .max(FACTORY_METRICS_WINDOW_DAYS_MAX)
      .nullable(),
  };
}

export const WORK_AGENTS_MAX = 500;

export const workAgentRowSchema = lazySchema(() =>
  z.object({
    agentId: z.string().min(1).max(191),
    kind: z.enum(["bot", "thread"]),
    /** The workers counted into this row. */
    workerCount: nonNegativeIntSchema,
    ...agentFigures(),
  }),
);
export type WorkAgentRow = z.infer<typeof workAgentRowSchema>;

/**
 * Every agent with work or usage in the period, or an open defect, in no
 * particular order: the list sorts and cuts. `totals` are the sum of the
 * rows; its cost sums the rows that have one, and is null when none has.
 */
export const hostWorkAgentsResponseSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1).max(191),
    window: usageSummaryWindowBoundsSchema,
    rows: z.array(workAgentRowSchema).max(WORK_AGENTS_MAX),
    totals: z.object(agentFigures()),
  }),
);
export type HostWorkAgentsResponse = z.infer<
  typeof hostWorkAgentsResponseSchema
>;
