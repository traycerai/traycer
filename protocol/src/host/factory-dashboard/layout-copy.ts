import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  factoryDashboardWriteOutcomeSchema,
  factoryTabTitleSchema,
  FACTORY_DASHBOARD_TABS_MAX,
  type FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard/dashboard-tabs";
import type { FactoryWorkLabel } from "@traycer/protocol/host/factory-dashboard/schemas";
import type { FactoryWidgetV2 } from "@traycer/protocol/host/factory-dashboard/widgets-v2";

/**
 * A dashboard's layout in other tasks:
 * `host.factory.dashboard.copyLayout@1.0` and `.layoutDefault@1.0`.
 *
 * What is copied is every tab with its title, its place and its charts, and
 * the definitions of the metrics those charts read. No number travels: a
 * chart of agents' own metric stays empty until an agent there reports it.
 */

const epicIdSchema = lazySchema(() => z.string().min(1).max(191));
const operationIdSchema = lazySchema(() => z.string().min(1).max(128));
const nonNegativeIntSchema = lazySchema(() => z.number().int().nonnegative());

/**
 * The label keys that name one thing, such as a pull request or an issue.
 * The work ledger's typed references, in its order.
 */
export const FACTORY_REFERENCE_LABEL_KEYS = [
  "github.pr",
  "github.issue",
  "linear.issue",
  "sentry.issue",
  "sentry.event",
  "incident",
  "traycer.work_item",
] as const;

const REFERENCE_LABEL_KEYS: ReadonlySet<string> = new Set(
  FACTORY_REFERENCE_LABEL_KEYS,
);

function widgetLabels(widget: FactoryWidgetV2): readonly FactoryWorkLabel[] {
  switch (widget.source) {
    case "work":
      return widget.query.filters.labels ?? [];
    case "items":
    case "custom":
      return widget.query.labels ?? [];
    case "usage":
    case "agents":
    case "sandboxes":
    case "summary":
      return [];
  }
}

/**
 * Whether a chart goes along with a copied layout. One filtered to a pull
 * request, an issue or another single thing of its task would never show
 * anything elsewhere, so it is left out.
 */
export function factoryWidgetCopies(widget: FactoryWidgetV2): boolean {
  return !widgetLabels(widget).some((label) =>
    REFERENCE_LABEL_KEYS.has(label.key.trim().toLowerCase()),
  );
}

/** How many charts a person sees on `tabs` that a copy leaves out. */
export function factoryChartsLeftOutOfCopy(
  tabs: readonly Pick<FactoryDashboardTab, "effective">[],
): number {
  return tabs
    .flatMap((tab) => tab.effective)
    .filter((widget) => !widget.layout.hidden && !factoryWidgetCopies(widget))
    .length;
}

/**
 * `host.factory.dashboard.copyLayout@1.0`: puts the layout `epicId` has now
 * onto `toEpicId`, a task the person can edit, as one set of changes with
 * one Undo there. Tabs the layout has not leave that task's tab row and can
 * be brought back. `operationId` is made once per press, so a retry replays.
 */
export const hostFactoryDashboardCopyLayoutRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: epicIdSchema,
      toEpicId: epicIdSchema,
      operationId: operationIdSchema,
    })
    .strict()
    .refine((request) => request.toEpicId !== request.epicId, {
      message: "a layout is copied to another task",
      path: ["toEpicId"],
    }),
);
export type HostFactoryDashboardCopyLayoutRequest = z.infer<
  typeof hostFactoryDashboardCopyLayoutRequestSchema
>;

/** `too_many_metrics`: the other task has no room for a metric the charts read. */
export const FACTORY_DASHBOARD_COPY_REFUSAL_RULES = [
  "too_many_metrics",
] as const;

/**
 * - `stale`: the other task's dashboard kept changing while the copy was
 *   written; nothing changed there, and the person can try again.
 * - `refused`: a rule in `refusal` stopped it; nothing changed there.
 */
export const hostFactoryDashboardCopyLayoutResponseSchema = lazySchema(() =>
  z
    .object({
      outcome: factoryDashboardWriteOutcomeSchema,
      /** Set exactly when `refused`. */
      refusal: z.enum(FACTORY_DASHBOARD_COPY_REFUSAL_RULES).nullable(),
    })
    .refine(
      (response) =>
        (response.outcome === "refused") === (response.refusal !== null),
      { message: "a refusal exactly when refused", path: ["refusal"] },
    ),
);
export type HostFactoryDashboardCopyLayoutResponse = z.infer<
  typeof hostFactoryDashboardCopyLayoutResponseSchema
>;

/**
 * `host.factory.dashboard.layoutDefault@1.0`: the layout the person's new
 * tasks start with. It is the person's own, whichever task asks. `save`
 * stores the layout `epicId` has now, over the one before; `clear` turns it
 * off. A task takes a copy the first time its dashboard is read or written,
 * so neither changes a task that has one.
 */
export const hostFactoryDashboardLayoutDefaultRequestSchema = lazySchema(() =>
  z
    .object({
      action: z.enum(["read", "save", "clear"]),
      epicId: epicIdSchema,
    })
    .strict(),
);
export type HostFactoryDashboardLayoutDefaultRequest = z.infer<
  typeof hostFactoryDashboardLayoutDefaultRequestSchema
>;

/** The default after the call; null when none is on. */
export const hostFactoryDashboardLayoutDefaultResponseSchema = lazySchema(() =>
  z.object({
    layoutDefault: z
      .object({
        savedAt: nonNegativeIntSchema,
        tabTitles: z
          .array(factoryTabTitleSchema)
          .min(1)
          .max(FACTORY_DASHBOARD_TABS_MAX),
      })
      .nullable(),
  }),
);
export type HostFactoryDashboardLayoutDefaultResponse = z.infer<
  typeof hostFactoryDashboardLayoutDefaultResponseSchema
>;
