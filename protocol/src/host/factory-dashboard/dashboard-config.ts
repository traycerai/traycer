import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  factoryWidgetIdSchema,
  factoryWidgetSchema,
  FACTORY_DASHBOARD_WIDGETS_MAX,
} from "@traycer/protocol/host/factory-dashboard/widgets";

/**
 * `host.factory.dashboard.get@1.0` and `host.factory.dashboard.reset@1.0`.
 * A Bot changes a dashboard through its tools; a person reads it and resets
 * local overrides back to the inherited widgets. History is untouched by
 * either.
 *
 * Frozen: released apps read these. `@1` is the Work tab alone; every tab
 * is `get@2.0` and `reset@2.0` in `dashboard-tabs.ts`.
 */

const nonNegativeIntSchema = lazySchema(() => z.number().int().nonnegative());

export const hostFactoryDashboardGetRequestSchema = lazySchema(() =>
  z.object({ epicId: z.string().min(1).max(191) }).strict(),
);
export type HostFactoryDashboardGetRequest = z.infer<
  typeof hostFactoryDashboardGetRequestSchema
>;

/**
 * `widgetIds: null` resets every local override. `operationId` is made once
 * per gesture, so a retried reset replays instead of applying twice.
 */
export const hostFactoryDashboardResetRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1).max(191),
      operationId: z.string().min(1).max(128),
      expectedVersion: nonNegativeIntSchema,
      widgetIds: z
        .array(factoryWidgetIdSchema)
        .min(1)
        .max(FACTORY_DASHBOARD_WIDGETS_MAX)
        .nullable(),
    })
    .strict(),
);
export type HostFactoryDashboardResetRequest = z.infer<
  typeof hostFactoryDashboardResetRequestSchema
>;

export const factoryDashboardConfigSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1).max(191),
    kind: z.enum(["task", "factory"]),
    /** The local overrides' version; a reset names it. */
    version: nonNegativeIntSchema,
    inherited: z.array(factoryWidgetSchema).max(FACTORY_DASHBOARD_WIDGETS_MAX),
    overrides: z.object({
      widgets: z.record(factoryWidgetIdSchema, factoryWidgetSchema),
    }),
    /** Inherited widgets with overrides applied, in layout order. */
    effective: z.array(factoryWidgetSchema).max(FACTORY_DASHBOARD_WIDGETS_MAX),
    overriddenWidgetIds: z
      .array(factoryWidgetIdSchema)
      .max(FACTORY_DASHBOARD_WIDGETS_MAX),
  }),
);
export type FactoryDashboardConfig = z.infer<
  typeof factoryDashboardConfigSchema
>;

/**
 * `stale`: `expectedVersion` was behind; nothing changed and `dashboard` is
 * the current configuration to reset from.
 */
export const hostFactoryDashboardResetResponseSchema = lazySchema(() =>
  z.object({
    outcome: z.enum(["applied", "replayed", "stale"]),
    dashboard: factoryDashboardConfigSchema,
  }),
);
export type HostFactoryDashboardResetResponse = z.infer<
  typeof hostFactoryDashboardResetResponseSchema
>;
