import { CONTEXT_USAGE_ROW_KEYS } from "@/lib/context-usage-rows";
import type { LayoutOverrides, LayoutValues } from "@/lib/layout/layout-values";

/**
 * The three densities, and the arithmetic that turns one of them plus a delta
 * into what the app draws.
 *
 * The values are held as the LAST-APPLIED preset plus the user's own override
 * delta (`LayoutOverrides`). Applying a preset replaces every value with the
 * preset's - the delta is cleared - and leaves the arrangement alone, so
 * placement, order and provider choices survive a change of density. What is
 * changed is measured by difference against the last-applied preset
 * (`layout-diff.ts`).
 */

export type LayoutPresetId = "default" | "compact" | "detailed";

export const LAYOUT_PRESET_IDS: ReadonlyArray<LayoutPresetId> = [
  "default",
  "compact",
  "detailed",
];

/** Each preset's name, as the form, its status line and its toast say it. */
export const PRESET_LABELS: Readonly<Record<LayoutPresetId, string>> = {
  default: "Default",
  compact: "Compact",
  detailed: "Detailed",
};

/**
 * Share Default with analytics so comparisons use the exact shipped values.
 */
export const SHIPPED_DEFAULT_VALUES: LayoutValues = {
  tracyTab: { shown: "shown" },
  usageLimits: {
    shown: "shown",
    reset: true,
    amount: "used",
    density: "auto",
    readingStyle: "bar",
  },
  // Omit the less actionable host memory reading to save a chip.
  resourceMonitor: {
    shown: "shown",
    cpu: true,
    memory: false,
    processes: true,
    ramShare: false,
    // Avoid per-row clutter while keeping the status bar total visible.
    // Detailed enables the rows.
    agentRows: false,
    density: "auto",
  },
  minimap: { shown: "shown" },
  // The gauge alone, as Compact draws it: the percentage left is in its
  // tooltip and accessible name, and the sentence is one Chip style away.
  contextUsage: {
    shown: "shown",
    style: "ring-only",
    pinBreakdown: false,
    pinnedFields: CONTEXT_USAGE_ROW_KEYS,
  },
  toolActivity: { size: "chip" },
  thinking: { shown: "shown", size: "chip" },
  timestamps: { shown: "shown" },
  messageButtons: { position: "above" },
  // Every composer element that can fold ships as its chip, which keeps every
  // verb the full row has. Detailed spells them out.
  messageQueue: { size: "chip" },
  runningAgents: { shown: "shown", size: "chip" },
  changedFiles: { shown: "shown", size: "chip" },
  background: { shown: "shown", size: "chip" },
  sandboxes: { shown: "shown", size: "chip" },
  todo: { shown: "shown", size: "chip" },
  goal: { shown: "shown", size: "chip" },
  attachImage: { shown: "shown" },
  access: { size: "chip" },
  model: {
    style: "text",
    ultracodeStyle: "text",
    reasoningControl: "slider",
    toolbarStyle: "flat",
  },
  mic: { shown: "shown" },
  call: { shown: "shown" },
  railBots: { shown: "shown" },
  railTerminals: { shown: "shown" },
  railBrowsers: { shown: "shown" },
  railSimulators: { shown: "auto" },
  railArtifacts: { shown: "shown" },
  railGitDiff: { shown: "shown" },
  railPullRequests: { shown: "auto" },
  // Keep the rail focused for new installs. Migration in layout-persisted.ts
  // preserves the earlier File Tree default unless the user overrode it.
  railFileTree: { shown: "hidden" },
  railSharing: { shown: "shown" },
  railComments: { shown: "auto" },
};

/**
 * Keep only the usage percentage. The dictation chord can replace Microphone.
 * Keep Attach for files on disk because paste and drop require the file in
 * hand. Call has no other trigger.
 */
const COMPACT_VALUES: LayoutValues = {
  ...SHIPPED_DEFAULT_VALUES,
  usageLimits: {
    shown: "shown",
    reset: false,
    amount: "used",
    density: "auto",
    readingStyle: "percent",
  },
  resourceMonitor: {
    shown: "shown",
    cpu: true,
    memory: false,
    processes: false,
    ramShare: false,
    // The sidebar's per-agent CPU/RSS/process readout crowds the agent titles
    // out of a narrow row; the status bar's total still reads.
    agentRows: false,
    density: "auto",
  },
  contextUsage: {
    shown: "shown",
    style: "ring-only",
    pinBreakdown: false,
    // Left at the full set even though the strip is unpinned: the fields only
    // read while the pin is on, so narrowing them here would be a change
    // nothing on screen shows and one a user would meet later, unexplained.
    pinnedFields: CONTEXT_USAGE_ROW_KEYS,
  },
  // Reasoning is commentary on work the transcript already shows; activity
  // rows stay, since approvals and failures ride them, and so does the time
  // on each message, which every density shows.
  thinking: { shown: "hidden", size: "chip" },
  model: {
    style: "bars",
    ultracodeStyle: "icon",
    reasoningControl: "slider",
    toolbarStyle: "flat",
  },
  mic: { shown: "hidden" },
};

/**
 * Everything the chrome can say, said: every reading in its long form, and
 * every element the composer can show shown.
 */
const DETAILED_VALUES: LayoutValues = {
  ...SHIPPED_DEFAULT_VALUES,
  usageLimits: {
    shown: "shown",
    reset: true,
    amount: "used",
    density: "auto",
    readingStyle: "bar",
  },
  resourceMonitor: {
    shown: "shown",
    cpu: true,
    memory: true,
    processes: true,
    ramShare: true,
    agentRows: true,
    density: "auto",
  },
  contextUsage: {
    shown: "shown",
    style: "text",
    pinBreakdown: true,
    pinnedFields: CONTEXT_USAGE_ROW_KEYS,
  },
  model: {
    style: "bars-text",
    ultracodeStyle: "icon-text",
    reasoningControl: "list",
    toolbarStyle: "flat",
  },
  toolActivity: { size: "full" },
  thinking: { shown: "shown", size: "full" },
  messageQueue: { size: "full" },
  runningAgents: { shown: "shown", size: "full" },
  changedFiles: { shown: "shown", size: "full" },
  background: { shown: "shown", size: "full" },
  sandboxes: { shown: "shown", size: "full" },
  todo: { shown: "shown", size: "full" },
  goal: { shown: "shown", size: "full" },
  access: { size: "full" },
};

export const PRESET_VALUES: Readonly<Record<LayoutPresetId, LayoutValues>> = {
  default: SHIPPED_DEFAULT_VALUES,
  compact: COMPACT_VALUES,
  detailed: DETAILED_VALUES,
};

/** The base preset's values with the override delta laid over them. */
export function effectiveLayoutValues(
  basePreset: LayoutPresetId,
  overrides: LayoutOverrides,
): LayoutValues {
  const base = PRESET_VALUES[basePreset];
  return {
    tracyTab: { ...base.tracyTab, ...overrides.tracyTab },
    usageLimits: { ...base.usageLimits, ...overrides.usageLimits },
    resourceMonitor: { ...base.resourceMonitor, ...overrides.resourceMonitor },
    minimap: { ...base.minimap, ...overrides.minimap },
    contextUsage: { ...base.contextUsage, ...overrides.contextUsage },
    toolActivity: { ...base.toolActivity, ...overrides.toolActivity },
    thinking: { ...base.thinking, ...overrides.thinking },
    timestamps: { ...base.timestamps, ...overrides.timestamps },
    messageButtons: { ...base.messageButtons, ...overrides.messageButtons },
    messageQueue: { ...base.messageQueue, ...overrides.messageQueue },
    runningAgents: { ...base.runningAgents, ...overrides.runningAgents },
    changedFiles: { ...base.changedFiles, ...overrides.changedFiles },
    background: { ...base.background, ...overrides.background },
    sandboxes: { ...base.sandboxes, ...overrides.sandboxes },
    todo: { ...base.todo, ...overrides.todo },
    goal: { ...base.goal, ...overrides.goal },
    attachImage: { ...base.attachImage, ...overrides.attachImage },
    access: { ...base.access, ...overrides.access },
    model: { ...base.model, ...overrides.model },
    mic: { ...base.mic, ...overrides.mic },
    call: { ...base.call, ...overrides.call },
    // Bots always stays shown: a layout saved with it hidden reads it as
    // shown, for every reader of the values (the rail, the editor's counts,
    // state words, order rows and frame preview).
    railBots: { ...base.railBots, ...overrides.railBots, shown: "shown" },
    railTerminals: { ...base.railTerminals, ...overrides.railTerminals },
    railBrowsers: { ...base.railBrowsers, ...overrides.railBrowsers },
    railSimulators: { ...base.railSimulators, ...overrides.railSimulators },
    railArtifacts: { ...base.railArtifacts, ...overrides.railArtifacts },
    railGitDiff: { ...base.railGitDiff, ...overrides.railGitDiff },
    railPullRequests: {
      ...base.railPullRequests,
      ...overrides.railPullRequests,
    },
    railFileTree: { ...base.railFileTree, ...overrides.railFileTree },
    railSharing: { ...base.railSharing, ...overrides.railSharing },
    railComments: { ...base.railComments, ...overrides.railComments },
  };
}
