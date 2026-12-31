import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  isFactoryBuiltInTabId,
  FACTORY_BUILT_IN_TAB_IDS,
} from "@traycer/protocol/host/factory-dashboard/default-tabs";
import {
  factoryWidgetIdSchema,
  FACTORY_DASHBOARD_WIDGETS_MAX,
} from "@traycer/protocol/host/factory-dashboard/widgets";
import {
  FACTORY_DASHBOARD_WIDGETS_READ_MAX,
  factoryWidgetListSchemaV2,
  factoryWidgetReadSchemaV2,
  factoryWidgetRecordSchemaV2,
  factoryWidgetSchemaV2,
  isKnownFactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard/widgets-v2";

/**
 * A dashboard with any set of tabs: `host.factory.dashboard.get@2.0`,
 * `.edit@1.0`, `.undo@1.0`, `.reset@2.0` and `.request@1.0`.
 *
 * A tab is data. Overview, Work and Usage are what every task starts with,
 * and a person or an agent can add, rename, move, change or remove any tab.
 * Every write is one set of edits that applies whole or not at all, and
 * names the version it read of each tab it touches, and `layoutVersion`
 * when it changes the tab row. A stale version refuses the whole set.
 */

const nonNegativeIntSchema = lazySchema(() => z.number().int().nonnegative());
const epicIdSchema = lazySchema(() => z.string().min(1).max(191));
const operationIdSchema = lazySchema(() => z.string().min(1).max(128));
const agentIdSchema = lazySchema(() => z.string().min(1).max(191));
const requestIdSchema = lazySchema(() => z.string().min(1).max(191));
const changeSetIdSchema = lazySchema(() => z.string().min(1).max(191));

export const FACTORY_DASHBOARD_TABS_MAX = 12;
export const FACTORY_DASHBOARD_TAB_TITLE_MAX = 40;

/** `overview`, `work` and `usage` name the built-in tabs and no other. */
export const factoryTabIdSchema = factoryWidgetIdSchema;

/**
 * Unique within a task ignoring case; the writer checks that across the
 * whole tab row.
 */
export const factoryTabTitleSchema = lazySchema(() =>
  z.string().min(1).max(FACTORY_DASHBOARD_TAB_TITLE_MAX),
);

/**
 * One tab. `inherited` is what a built-in tab resets to and is empty for any
 * other tab; `overrides` are its saved changes by widget id; `effective` is
 * what it draws, in layout order. `version` counts this tab's writes.
 */
export const factoryDashboardTabSchema = lazySchema(() =>
  z
    .object({
      tabId: factoryTabIdSchema,
      title: factoryTabTitleSchema,
      builtIn: z.boolean(),
      version: nonNegativeIntSchema,
      inherited: factoryWidgetListSchemaV2,
      overrides: z.object({ widgets: factoryWidgetRecordSchemaV2 }),
      effective: factoryWidgetListSchemaV2,
      overriddenWidgetIds: z
        .array(factoryWidgetIdSchema)
        .max(FACTORY_DASHBOARD_WIDGETS_READ_MAX),
    })
    .superRefine((tab, ctx) => {
      if (tab.builtIn !== isFactoryBuiltInTabId(tab.tabId)) {
        ctx.addIssue({
          code: "custom",
          message: `only ${FACTORY_BUILT_IN_TAB_IDS.join(", ")} are built in`,
          path: ["builtIn"],
        });
      }
      if (!tab.builtIn && tab.inherited.length > 0) {
        ctx.addIssue({
          code: "custom",
          message: "a tab that is not built in inherits nothing",
          path: ["inherited"],
        });
      }
    }),
);
export type FactoryDashboardTab = z.infer<typeof factoryDashboardTabSchema>;

/**
 * The versions a write read: the tab row's, when it changes the row, and
 * each tab's it touches.
 */
export const factoryDashboardVersionsSchema = lazySchema(() =>
  z
    .object({
      layout: nonNegativeIntSchema.nullable(),
      tabs: z.record(factoryTabIdSchema, nonNegativeIntSchema),
    })
    .strict(),
);
export type FactoryDashboardVersions = z.infer<
  typeof factoryDashboardVersionsSchema
>;

/**
 * The widgets an edit carries. A write is checked strictly; a reader of a
 * preview leaves out a widget whose source it does not know, as it does in
 * a tab.
 */
function writeWidgetSchemas() {
  return {
    widget: factoryWidgetSchemaV2,
    widgets: z.array(factoryWidgetSchemaV2).max(FACTORY_DASHBOARD_WIDGETS_MAX),
  };
}
function readWidgetSchemas() {
  return {
    widget: factoryWidgetReadSchemaV2,
    widgets: factoryWidgetListSchemaV2,
  };
}

/** Every edit a person may make. Requests are strict, like every write here. */
function personEditVariants<
  Widget extends z.ZodType,
  Widgets extends z.ZodType,
>({ widget, widgets }: { widget: Widget; widgets: Widgets }) {
  return [
    z
      .object({ op: z.literal("putWidget"), tabId: factoryTabIdSchema, widget })
      .strict(),
    z
      .object({
        op: z.literal("addTab"),
        tabId: factoryTabIdSchema.refine(
          (tabId) => !isFactoryBuiltInTabId(tabId),
          "a built-in tab comes back with bringBackTab or a reset",
        ),
        title: factoryTabTitleSchema,
        widgets,
        /** The tab whose charts it starts with, before `widgets` apply. */
        copyOf: factoryTabIdSchema.nullable(),
      })
      .strict(),
    z
      .object({
        op: z.literal("renameTab"),
        tabId: factoryTabIdSchema,
        title: factoryTabTitleSchema,
      })
      .strict(),
    z
      .object({
        op: z.literal("moveTab"),
        tabId: factoryTabIdSchema,
        /** Its place in the tab row after the move, from 0. */
        index: z
          .number()
          .int()
          .min(0)
          .max(FACTORY_DASHBOARD_TABS_MAX - 1),
      })
      .strict(),
    /** Leaves the tab row; its charts are kept and an agent can bring it back. */
    z
      .object({ op: z.literal("removeTab"), tabId: factoryTabIdSchema })
      .strict(),
  ] as const;
}

function editVariants<
  Widget extends z.ZodType,
  Widgets extends z.ZodType,
>(schemas: { widget: Widget; widgets: Widgets }) {
  return [
    ...personEditVariants(schemas),
    z
      .object({ op: z.literal("bringBackTab"), tabId: factoryTabIdSchema })
      .strict(),
  ] as const;
}

export const factoryDashboardPersonEditSchema = lazySchema(() =>
  z.discriminatedUnion("op", personEditVariants(writeWidgetSchemas())),
);
export type FactoryDashboardPersonEdit = z.infer<
  typeof factoryDashboardPersonEditSchema
>;

/**
 * One edit, by a person, an agent or a preview. `bringBackTab` puts a
 * removed tab back as it was, to its old place; only an agent sends it.
 */
export const factoryDashboardEditSchema = lazySchema(() =>
  z.discriminatedUnion("op", editVariants(writeWidgetSchemas())),
);
export type FactoryDashboardEdit = z.infer<typeof factoryDashboardEditSchema>;

/**
 * At most every tab replaced in one set: each added with its charts and
 * each old one removed, with room for moves and renames.
 */
export const FACTORY_DASHBOARD_EDITS_MAX =
  FACTORY_DASHBOARD_TABS_MAX * (FACTORY_DASHBOARD_WIDGETS_MAX + 4);

export const FACTORY_DASHBOARD_NOTICE_ACTIONS = [
  "added",
  "changed",
  "hidden",
  "renamed",
  "moved",
  "removed",
  "restored",
] as const;

/** Who made a set of changes. `agentId` is null for a person. */
export const factoryDashboardActorSchema = lazySchema(() =>
  z.object({
    kind: z.enum(["bot", "thread", "worker", "person"]),
    agentId: agentIdSchema.nullable(),
  }),
);
export type FactoryDashboardActor = z.infer<typeof factoryDashboardActorSchema>;

export const FACTORY_DASHBOARD_NOTICES_MAX = 20;
export const FACTORY_DASHBOARD_NOTICE_DAYS_MAX = 30;

/**
 * A set of changes no person asked for, as the notice with its one Undo
 * draws it. A tab-level item names no widget. `undoable` turns false once
 * something in the set changed since.
 */
export const factoryDashboardNoticeSchema = lazySchema(() =>
  z.object({
    changeSetId: changeSetIdSchema,
    at: nonNegativeIntSchema,
    actor: factoryDashboardActorSchema,
    items: z
      .array(
        z.object({
          action: z.enum(FACTORY_DASHBOARD_NOTICE_ACTIONS),
          tabId: factoryTabIdSchema,
          tabTitle: factoryTabTitleSchema,
          widgetId: factoryWidgetIdSchema.nullable(),
          widgetTitle: z.string().min(1).max(80).nullable(),
        }),
      )
      .min(1)
      .max(FACTORY_DASHBOARD_EDITS_MAX),
    undoable: z.boolean(),
  }),
);
export type FactoryDashboardNotice = z.infer<
  typeof factoryDashboardNoticeSchema
>;

function isKnownEdit(
  edit:
    | FactoryDashboardEdit
    | { op: "putWidget"; tabId: string; widget: { source: string } },
): edit is FactoryDashboardEdit {
  return edit.op !== "putWidget" || isKnownFactoryWidgetV2(edit.widget);
}

/**
 * A set of edits an agent made because a person asked, waiting for a person
 * to keep or discard it. `tabs` are the tabs it touches or adds as they would
 * look; `stale` says something it touches changed since, so keeping it would
 * be refused.
 */
export const factoryDashboardPreviewSchema = lazySchema(() =>
  z.object({
    requestId: requestIdSchema,
    agentId: agentIdSchema,
    at: nonNegativeIntSchema,
    /**
     * A `putWidget` of a source the reader does not know is left out, so a
     * preview of nothing else reads with no edits; it can still be kept or
     * discarded.
     */
    edits: z
      .array(z.discriminatedUnion("op", editVariants(readWidgetSchemas())))
      .min(1)
      .max(FACTORY_DASHBOARD_EDITS_MAX)
      .transform((edits) => edits.filter(isKnownEdit)),
    tabs: z.array(factoryDashboardTabSchema).max(FACTORY_DASHBOARD_TABS_MAX),
    removedTabIds: z.array(factoryTabIdSchema).max(FACTORY_DASHBOARD_TABS_MAX),
    stale: z.boolean(),
  }),
);
export type FactoryDashboardPreview = z.infer<
  typeof factoryDashboardPreviewSchema
>;

/** What a person asks an agent to change. */
export const factoryDashboardRequestAboutSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("tab"), tabId: factoryTabIdSchema }).strict(),
    z
      .object({
        kind: z.literal("widget"),
        tabId: factoryTabIdSchema,
        widgetId: factoryWidgetIdSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("newTab"),
        copyOf: factoryTabIdSchema.nullable(),
      })
      .strict(),
  ]),
);
export type FactoryDashboardRequestAbout = z.infer<
  typeof factoryDashboardRequestAboutSchema
>;

/**
 * - `draft`: in a chat's draft, not sent yet.
 * - `sent`: the agent has it.
 * - `preview`: the agent answered with a preview, in `previews`.
 * - `failed`: the agent refused, with `reason`.
 * - `kept`, `discarded`, `cancelled`: ended.
 */
export const FACTORY_DASHBOARD_REQUEST_STATES = [
  "draft",
  "sent",
  "preview",
  "kept",
  "discarded",
  "failed",
  "cancelled",
] as const;
export type FactoryDashboardRequestState =
  (typeof FACTORY_DASHBOARD_REQUEST_STATES)[number];

export const FACTORY_DASHBOARD_REQUEST_NOTE_MAX = 2000;

export const factoryDashboardRequestSchema = lazySchema(() =>
  z
    .object({
      requestId: requestIdSchema,
      about: factoryDashboardRequestAboutSchema,
      note: z.string().min(1).max(FACTORY_DASHBOARD_REQUEST_NOTE_MAX),
      agentId: agentIdSchema.nullable(),
      state: z.enum(FACTORY_DASHBOARD_REQUEST_STATES),
      /** The agent's words; set exactly when `failed`. */
      reason: z
        .string()
        .min(1)
        .max(FACTORY_DASHBOARD_REQUEST_NOTE_MAX)
        .nullable(),
      createdAt: nonNegativeIntSchema,
      updatedAt: nonNegativeIntSchema,
    })
    .refine(
      (request) => (request.state === "failed") === (request.reason !== null),
      {
        message: "a reason exactly when failed",
        path: ["reason"],
      },
    ),
);
export type FactoryDashboardRequest = z.infer<
  typeof factoryDashboardRequestSchema
>;

export const FACTORY_DASHBOARD_OPEN_REQUESTS_MAX = 50;

/**
 * `host.factory.dashboard.get@2.0`, asked as `@1.0` is. `tabs` in tab order, at least one.
 * `notices` newest first, none older than 30 days. `requests` are the ones
 * not ended and without a preview: `draft`, `sent` and `failed`.
 */
export const factoryDashboardSchemaV20 = lazySchema(() =>
  z.object({
    epicId: epicIdSchema,
    kind: z.enum(["task", "factory"]),
    layoutVersion: nonNegativeIntSchema,
    tabs: z
      .array(factoryDashboardTabSchema)
      .min(1)
      .max(FACTORY_DASHBOARD_TABS_MAX),
    notices: z
      .array(factoryDashboardNoticeSchema)
      .max(FACTORY_DASHBOARD_NOTICES_MAX),
    previews: z
      .array(factoryDashboardPreviewSchema)
      .max(FACTORY_DASHBOARD_TABS_MAX),
    requests: z
      .array(factoryDashboardRequestSchema)
      .max(FACTORY_DASHBOARD_OPEN_REQUESTS_MAX),
  }),
);

/**
 * The dashboard with `previewCalls`: for each of `previews`, the
 * `operationId` of the agent's `traycer_dashboard` change that made it, as
 * the agent sent it. A chat keeps a call's input and not its answer, so this
 * is how it finds the preview of a change that names no `requestId`. `null`
 * from a server or a computer that does not say, which is not "none waits".
 */
export const factoryDashboardSchemaV2 = lazySchema(() =>
  factoryDashboardSchemaV20.extend({
    previewCalls: z
      .array(
        z.object({
          operationId: operationIdSchema,
          requestId: requestIdSchema,
        }),
      )
      .max(FACTORY_DASHBOARD_TABS_MAX)
      .nullable()
      .default(null),
  }),
);
export type FactoryDashboardV2 = z.infer<typeof factoryDashboardSchemaV2>;

/**
 * - `stale`: a version named was behind; nothing changed and `dashboard` is
 *   the one in force.
 * - `refused`: the result would break a rule, named in `refusal`; nothing
 *   changed.
 */
export const factoryDashboardWriteOutcomeSchema = lazySchema(() =>
  z.enum(["applied", "replayed", "stale", "refused"]),
);
export type FactoryDashboardWriteOutcome = z.infer<
  typeof factoryDashboardWriteOutcomeSchema
>;

export const FACTORY_DASHBOARD_REFUSAL_RULES = [
  "too_many_tabs",
  "too_many_widgets",
  "last_tab",
  "title_taken",
  "tab_missing",
  "tab_exists",
  "preview_waiting",
  "not_built_in",
] as const;

export const factoryDashboardRefusalSchema = lazySchema(() =>
  z.object({
    rule: z.enum(FACTORY_DASHBOARD_REFUSAL_RULES),
    tabId: factoryTabIdSchema.nullable(),
  }),
);
export type FactoryDashboardRefusal = z.infer<
  typeof factoryDashboardRefusalSchema
>;

function writeResponseFields<Dashboard extends z.ZodType>(
  dashboard: Dashboard,
) {
  return {
    outcome: factoryDashboardWriteOutcomeSchema,
    /** Set exactly when `refused`. */
    refusal: factoryDashboardRefusalSchema.nullable(),
    dashboard,
  };
}

function refusedExactlyWithRefusal(
  response: { outcome: FactoryDashboardWriteOutcome; refusal: unknown },
  ctx: z.RefinementCtx,
): void {
  if ((response.outcome === "refused") !== (response.refusal !== null)) {
    ctx.addIssue({
      code: "custom",
      message: "a refusal exactly when refused",
      path: ["refusal"],
    });
  }
}

/** The answer to every write: the outcome and the dashboard after it. */
export const hostFactoryDashboardWriteResponseSchema = lazySchema(() =>
  z
    .object(writeResponseFields(factoryDashboardSchemaV2))
    .superRefine(refusedExactlyWithRefusal),
);
/** The same before `previewCalls`. */
export const hostFactoryDashboardWriteResponseSchemaV10 = lazySchema(() =>
  z
    .object(writeResponseFields(factoryDashboardSchemaV20))
    .superRefine(refusedExactlyWithRefusal),
);
export type HostFactoryDashboardWriteResponse = z.infer<
  typeof hostFactoryDashboardWriteResponseSchema
>;

/**
 * `host.factory.dashboard.edit@1.0`: a person's own edits, saved at once and
 * recorded as theirs, so they make no notice. `operationId` is made once per
 * gesture, so a retry replays instead of applying twice.
 */
export const hostFactoryDashboardEditRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: epicIdSchema,
      operationId: operationIdSchema,
      versions: factoryDashboardVersionsSchema,
      edits: z
        .array(factoryDashboardPersonEditSchema)
        .min(1)
        .max(FACTORY_DASHBOARD_EDITS_MAX),
    })
    .strict(),
);
export type HostFactoryDashboardEditRequest = z.infer<
  typeof hostFactoryDashboardEditRequestSchema
>;

/**
 * `host.factory.dashboard.undo@1.0`: puts back one whole set of changes, the
 * notice's Undo. `stale` when something in it changed since.
 */
export const hostFactoryDashboardUndoRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: epicIdSchema,
      changeSetId: changeSetIdSchema,
      operationId: operationIdSchema,
    })
    .strict(),
);
export type HostFactoryDashboardUndoRequest = z.infer<
  typeof hostFactoryDashboardUndoRequestSchema
>;

/**
 * `host.factory.dashboard.reset@2.0`. `tabId` null is "Reset all tabs to
 * default": Overview, Work and Usage as a new task has them, and every other
 * tab removed. With a tab, `widgetIds` resets only those of its charts, and
 * null all of them; a reset of all tabs names no widgets.
 */
export const hostFactoryDashboardResetRequestSchemaV20 = lazySchema(() =>
  z
    .object({
      epicId: epicIdSchema,
      operationId: operationIdSchema,
      versions: factoryDashboardVersionsSchema,
      tabId: factoryTabIdSchema.nullable(),
      widgetIds: z
        .array(factoryWidgetIdSchema)
        .min(1)
        .max(FACTORY_DASHBOARD_WIDGETS_MAX)
        .nullable(),
    })
    .strict()
    .refine((request) => request.tabId !== null || request.widgetIds === null, {
      message: "a reset of all tabs names no widgets",
      path: ["widgetIds"],
    }),
);
export type HostFactoryDashboardResetRequestV20 = z.infer<
  typeof hostFactoryDashboardResetRequestSchemaV20
>;

function requestAnswer<const Action extends "cancel" | "keep" | "discard">(
  action: Action,
) {
  return z
    .object({
      action: z.literal(action),
      epicId: epicIdSchema,
      operationId: operationIdSchema,
      requestId: requestIdSchema,
    })
    .strict();
}

/**
 * `host.factory.dashboard.request@1.0`: a person's request to an agent.
 * `create` makes one for the draft of the agent's chat; `cancel` ends it
 * before an answer; `keep` and `discard` answer its preview. Keep is `stale`
 * when something the preview touches changed since its base versions.
 */
export const hostFactoryDashboardRequestRequestSchema = lazySchema(() =>
  z.discriminatedUnion("action", [
    z
      .object({
        action: z.literal("create"),
        epicId: epicIdSchema,
        operationId: operationIdSchema,
        about: factoryDashboardRequestAboutSchema,
        note: z.string().min(1).max(FACTORY_DASHBOARD_REQUEST_NOTE_MAX),
        agentId: agentIdSchema.nullable(),
      })
      .strict(),
    requestAnswer("cancel"),
    requestAnswer("keep"),
    requestAnswer("discard"),
  ]),
);
export type HostFactoryDashboardRequestRequest = z.infer<
  typeof hostFactoryDashboardRequestRequestSchema
>;

/** A write's answer with the request as it is after it. */
export const hostFactoryDashboardRequestResponseSchema = lazySchema(() =>
  z
    .object({
      ...writeResponseFields(factoryDashboardSchemaV2),
      request: factoryDashboardRequestSchema,
    })
    .superRefine(refusedExactlyWithRefusal),
);
/** The same before `previewCalls`. */
export const hostFactoryDashboardRequestResponseSchemaV10 = lazySchema(() =>
  z
    .object({
      ...writeResponseFields(factoryDashboardSchemaV20),
      request: factoryDashboardRequestSchema,
    })
    .superRefine(refusedExactlyWithRefusal),
);
export type HostFactoryDashboardRequestResponse = z.infer<
  typeof hostFactoryDashboardRequestResponseSchema
>;
