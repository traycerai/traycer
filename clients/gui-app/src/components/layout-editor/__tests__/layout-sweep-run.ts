import { act } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  advanceSweepTime,
  holdClocksStill,
  resetToShippedLayout,
  sameSignature,
  shippedLayoutSnapshot,
  stopSweep,
  SWEEP_CONFIGURED_PROVIDERS,
  type SweepMount,
  type SweepWindow,
} from "@/components/layout-editor/__tests__/layout-sweep-fixtures";
import { mountSweepWindow } from "@/components/layout-editor/__tests__/layout-sweep-harness";
import {
  buildSweepPlan,
  sweepCounts,
  sweepEntryName,
  type SweepEntry,
} from "@/components/layout-editor/__tests__/layout-sweep-plan";
import { isMobileApp } from "@/lib/mobile-app";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import {
  getLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Shared sweep runner, environment setup and silence rules for the
 * layout-settings effect sweep suites:
 * - `layout-settings-effect-sweep.test.tsx` (the sample workspace window),
 * - `layout-settings-effect-sweep-task-window.test.tsx` (a task's window),
 * - `layout-settings-effect-sweep-page-census.test.tsx` (registries and the
 *   mounted Settings > Layout page).
 */

export const AVAILABILITY: SettingsAvailabilityContext = {
  runnerHost: null,
  featureSettings: null,
  mobileApp: isMobileApp(),
  // Both windows are composed at a desktop width: the phone layout is not
  // drawn, so the rows only it draws (the small-screen footer) have no control.
  phoneLayout: false,
  soundtrackOffered: false,
  soundtrackRecordingOffered: false,
  soundtrackOn: false,
  tracyOn: true,
};

// ── Silence, as data ────────────────────────────────────────────────────────

/**
 * Operations that change a setting and, by design, nothing on screen - each
 * with the ruling that says so. Anything else that changes nothing fails, and
 * so does an entry listed here that DOES change something: a stale exemption
 * is a setting that started working with nobody noticing the list.
 *
 * Ported from the driver's `EXPECTED_SILENT`, entry by entry: what still holds
 * in jsdom is kept, what no longer holds is gone (the Pull requests and
 * Comments rule finds no pull requests in either window, but a Shown pin draws
 * the rail icon in the task window, so those are not silent there), and what
 * jsdom adds is new (the parked-readings memory, which nothing draws from).
 */
export interface SilentExemption {
  readonly id: string;
  readonly matches: (entry: SweepEntry) => boolean;
  readonly why: string;
}

const CONFIGURED_PREFIXES = SWEEP_CONFIGURED_PROVIDERS.map(
  (providerId) => `provider-display:${providerId}:`,
);

export const EXPECTED_SILENT: ReadonlyArray<SilentExemption> = [
  {
    id: "unconfigured-provider-hidden",
    matches: (entry) =>
      entry.source === "provider-display" &&
      !CONFIGURED_PREFIXES.some((prefix) => entry.id.startsWith(prefix)),
    why: "the watched host has signed in Codex and Claude Code only, so every other provider draws no reading to hide",
  },
  {
    id: "model-reasoning-control",
    matches: (entry) =>
      entry.id.startsWith("region-style:model:reasoningControl"),
    why: "the footer it styles is inside the model picker, which is closed here; the row pictures both options, and the editor opens its sample picker while Model is selected (L-173)",
  },
  {
    id: "model-ultracode-style",
    matches: (entry) =>
      entry.id.startsWith("region-style:model:ultracodeStyle"),
    why: "neither window has a chat with Ultracode on, so the model chip draws no request for the style to change; the row pictures all three styles on a Claude chip with the request on",
  },
  {
    id: "status-bar-parked",
    matches: (entry) => entry.id === "arrangement-field:statusBarParked",
    why: "it only remembers what the Toggle status bar command last sent up, for the next press to bring back; nothing draws from it",
  },
  {
    id: "simulators-hidden",
    matches: (entry) => entry.id === "region-display:railSimulators:hidden",
    why: "the Mobile simulators panel draws where a machine can run one or the task holds one, and neither window has either, so Auto already draws no icon for Hidden to take away; the Shown pin does draw one, so that half is not silent",
  },
  {
    id: "file-tree-stack",
    matches: (entry) => entry.id === "rail-structure:stack-below:railFileTree",
    why: "File Tree is off in the shipped layout, so joining it to the panel below leaves the stack with one shown member, which the rail draws standing alone",
  },
  {
    id: "browsers-simulators-stack",
    matches: (entry) =>
      [
        "rail-structure:remove-stack:stack:railBrowsers+railSimulators",
        "rail-structure:unstack:railBrowsers",
        "rail-structure:unstack:railSimulators",
      ].includes(entry.id),
    why: "Mobile simulators draws where a machine can run one or the task holds one, and neither window has either, so the shipped Browsers stack already draws as Browsers alone; removing it or unstacking either member changes nothing on screen",
  },
];

/**
 * Settings whose surface exists only in a task's window (`"epic"`), where they
 * are asserted to change the column.
 */
export const SILENT_IN_SAMPLE_WINDOW: ReadonlyArray<SilentExemption> = [
  {
    id: "task-rail-shown-pins",
    matches: (entry) =>
      entry.id === "region-display:railPullRequests:shown" ||
      entry.id === "region-display:railComments:shown",
    why: "the sample workspace already seeds pull requests and comments so Auto draws both rail icons there; pinning Shown changes the task window, where Auto draws neither",
  },
  {
    id: "side-tab-activity-working-agents",
    matches: (entry) => entry.id === "surface-row:sideTabView:bots",
    why: "the Activity view nests working agents under an open task's row, which only the task window seeds",
  },
  {
    id: "task-sidebar-start-collapsed",
    matches: (entry) => entry.id === "surface-row:sidebarStartCollapsed",
    why: "the sample workspace is a route sheet without a collapsible task sidebar; the task window mounts EpicSurfaceSheets with useMainPanelCollapsed",
  },
  {
    id: "task-title-actions",
    matches: (entry) => entry.id.startsWith("surface-row:taskTitleActions:"),
    why: "pinned task title actions draw in PanelTaskHeader and TaskPanelMoreMenu, which only a task's sidebar mounts",
  },
];

const TRANSCRIPT_AND_MINIMAP_REGIONS: ReadonlySet<string> = new Set([
  "toolActivity",
  "thinking",
  "timestamps",
  "minimap",
]);

const DOCK_AND_CONTEXT_REGIONS: ReadonlySet<string> = new Set([
  "contextUsage",
  "runningAgents",
  "changedFiles",
  "background",
  "sandboxes",
  "todo",
  "goal",
]);

const COMPOSER_TOOLBAR_REGIONS: ReadonlySet<string> = new Set([
  "attachImage",
  "access",
  "model",
  "mic",
  "call",
]);

function entryRegionId(entry: SweepEntry): string | null {
  if (
    entry.source !== "region-display" &&
    entry.source !== "region-position" &&
    entry.source !== "region-style" &&
    entry.source !== "region-fine-tune"
  ) {
    return null;
  }
  return entry.id.split(":")[1] ?? null;
}

function entryOrderGroup(entry: SweepEntry): string | null {
  if (entry.source !== "order-list") return null;
  return entry.id.split(":")[1] ?? null;
}

/**
 * Settings whose surface is inside the hosted chat body (`SampleWorkspaceBody`
 * draws the real transcript, turn minimap, dock and composer; `EpicWindowSurface`
 * mounts a `data-sweep-hosted-body` stand-in) or depends on seeded pull requests
 * and comments in the rail (`"sample"`). Each is asserted to change `"sample"`.
 */
export const SILENT_IN_TASK_WINDOW: ReadonlyArray<SilentExemption> = [
  {
    id: "hosted-chat-transcript-and-minimap",
    matches: (entry) => {
      const region = entryRegionId(entry);
      return (
        (region !== null && TRANSCRIPT_AND_MINIMAP_REGIONS.has(region)) ||
        entry.id === "surface-row:readingWidth:wide" ||
        entry.id === "arrangement-field:wideReadingWidthPx"
      );
    },
    why: "the task window harness mounts a static hosted-body stand-in instead of a live chat transcript and turn minimap; the sample workspace mounts SampleWorkspaceBody",
  },
  {
    id: "hosted-chat-dock-and-context",
    matches: (entry) => {
      const region = entryRegionId(entry);
      const group = entryOrderGroup(entry);
      return (
        (region !== null && DOCK_AND_CONTEXT_REGIONS.has(region)) ||
        group === "dock" ||
        group === "pinnedFields"
      );
    },
    why: "the chat dock and context-usage chip sit inside the hosted chat body, which only the sample workspace mounts",
  },
  {
    id: "hosted-chat-composer-toolbar",
    matches: (entry) => {
      const region = entryRegionId(entry);
      const group = entryOrderGroup(entry);
      return (
        (region !== null &&
          COMPOSER_TOOLBAR_REGIONS.has(region) &&
          !entry.id.startsWith("region-style:model:reasoningControl") &&
          !entry.id.startsWith("region-style:model:ultracodeStyle")) ||
        group === "toolbarLeft" ||
        group === "toolbarRight" ||
        entry.id === "surface-row:toolbarStyle:bordered"
      );
    },
    why: "the composer toolbar sits inside the hosted chat body, which only the sample workspace mounts",
  },
  {
    id: "task-rail-unseeded-prs-and-comments",
    matches: (entry) =>
      [
        "region-display:railPullRequests:hidden",
        "region-display:railComments:hidden",
        "rail-structure:add-divider",
        "rail-structure:remove-divider",
        "rail-structure:remove-stack:stack:railGitDiff+railPullRequests",
        "rail-structure:unstack:railGitDiff",
        "rail-structure:unstack:railPullRequests",
        "rail-structure:stack-below:railPullRequests",
        "rail-structure:stack-below:railSharing",
      ].includes(entry.id),
    why: "the task window seeds no pull requests or comments, so Auto already hides both rail items there and collapses stacks or dividers bordering them; the sample workspace seeds both",
  },
];

function exemptionsForWindow(
  windowKind: SweepWindow,
): ReadonlyArray<SilentExemption> {
  return windowKind === "sample"
    ? [...EXPECTED_SILENT, ...SILENT_IN_SAMPLE_WINDOW]
    : [...EXPECTED_SILENT, ...SILENT_IN_TASK_WINDOW];
}

// ── The sweep ───────────────────────────────────────────────────────────────

export interface EntryResult {
  readonly entry: SweepEntry;
  /** The write changed the stored layout. */
  readonly stored: boolean;
  /** The app column rendered differently afterwards. */
  readonly changed: boolean;
  /** Nothing moved between the baseline and a second look at it, before the write. */
  readonly baselineHeld: boolean;
}

export interface WindowRun {
  readonly window: SweepWindow;
  readonly pristine: string;
  /** The pristine column after one warm-up pass, and after a second. */
  readonly warmed: string;
  readonly idle: ReadonlyArray<string>;
  /** After a store write that changes nothing: the same layout, written back. */
  readonly nullWrite: string;
  readonly plan: ReadonlyArray<SweepEntry>;
  readonly results: ReadonlyArray<EntryResult>;
  readonly elapsedMs: number;
}

/** How many settles the noise control watches, and how long it waits between. */
const IDLE_SETTLES = 12;
const IDLE_GAP_MS = 25;

export function sweepPlan(): ReadonlyArray<SweepEntry> {
  return buildSweepPlan({
    shipped: shippedLayoutSnapshot(),
    availability: AVAILABILITY,
    configuredProviders: SWEEP_CONFIGURED_PROVIDERS,
  });
}

/** Holds clocks still and enables the voice and Tracy settings the plan assumes. */
export function installSweepEnvironment(): void {
  let releaseClocks: (() => void) | null = null;
  let priorVoiceInputEnabled: boolean | null = null;

  beforeAll(() => {
    releaseClocks = holdClocksStill();
    priorVoiceInputEnabled = useSettingsStore.getState().voiceInputEnabled;
    useSettingsStore.getState().setVoiceInputEnabled(true);
    useSettingsStore.getState().setTracyEnabled(true);
  });

  afterEach(stopSweep);

  afterAll(async () => {
    await stopSweep();
    releaseClocks?.();
    useSettingsStore.getState().setTracyEnabled(false);
    if (priorVoiceInputEnabled !== null) {
      useSettingsStore.getState().setVoiceInputEnabled(priorVoiceInputEnabled);
    }
  });
}

/** Every entry's writes once, in order, with nothing read. */
async function warmUp(
  mount: SweepMount,
  plan: ReadonlyArray<SweepEntry>,
): Promise<void> {
  for (const entry of plan) {
    act(() => {
      resetToShippedLayout();
      for (const step of entry.given) {
        step.run();
      }
    });
    act(() => {
      entry.write.run();
    });
  }
  await mount.settle(null);
}

export async function sweepWindow(windowKind: SweepWindow): Promise<WindowRun> {
  const started = performance.now();
  const mount = await mountSweepWindow(windowKind);
  const plan = sweepPlan();

  // Warm-up: every entry once, unrecorded. A tree keeps things it only sets
  // the first time something re-renders (dnd-kit puts an inline
  // `transition: transform 0ms linear` on a sortable row the first time its
  // list re-renders), and a baseline taken before that would see the first
  // write of a setting that changes nothing as a change. After a pass every
  // such thing has happened, and a second pass proves none is left.
  await warmUp(mount, plan);
  const warmed = await mount.apply(() => {
    resetToShippedLayout();
  });
  await warmUp(mount, plan);
  const stillWarm = await mount.apply(() => {
    resetToShippedLayout();
  });

  // The noise control: settled, then watched with nothing written.
  const pristine = stillWarm;
  const idle: string[] = [pristine];
  let lastIdle = pristine;
  for (let index = 0; index < IDLE_SETTLES; index += 1) {
    await mount.settle(lastIdle);
    await advanceSweepTime(IDLE_GAP_MS);
    lastIdle = mount.signature();
    idle.push(lastIdle);
  }

  // The other half of the control: a write that changes nothing, which
  // re-renders every subscriber, must not change the HTML either.
  const nullWrite = await mount.apply(() => {
    useLayoutStore.getState().replaceAll(getLayoutSnapshot());
  });

  const shippedStored = JSON.stringify(shippedLayoutSnapshot());
  const results: EntryResult[] = [];
  for (const entry of plan) {
    const before = await mount.apply(() => {
      resetToShippedLayout();
      for (const step of entry.given) {
        step.run();
      }
    });
    // Per entry, the same control: nothing moved without a write.
    const settledBefore = await mount.settle(before);
    const baselineHeld = settledBefore === before;
    const storedBefore =
      entry.given.length === 0
        ? shippedStored
        : JSON.stringify(getLayoutSnapshot());
    const after = await mount.apply(() => {
      entry.write.run();
    });
    const storedAfter = JSON.stringify(getLayoutSnapshot());
    results.push({
      entry,
      stored: storedAfter !== storedBefore,
      changed: !sameSignature(after, before),
      baselineHeld,
    });
  }

  mount.unmount();
  return {
    window: windowKind,
    pristine,
    warmed,
    idle,
    nullWrite,
    plan,
    results,
    elapsedMs: performance.now() - started,
  };
}

export function installWindowSweepSuite(
  windowKind: SweepWindow,
  windowLabel: string,
  extraAssertions: ((getRun: () => WindowRun) => void) | null,
): () => WindowRun {
  installSweepEnvironment();
  let currentRun: WindowRun | null = null;

  const runOf = (): WindowRun => {
    if (currentRun === null) throw new Error(`${windowKind} was not swept`);
    return currentRun;
  };

  beforeAll(async () => {
    currentRun = await sweepWindow(windowKind);
  }, 120_000);

  const exemptions = exemptionsForWindow(windowKind);
  const exemptionFor = (entry: SweepEntry): SilentExemption | null =>
    exemptions.find((exemption) => exemption.matches(entry)) ?? null;

  describe(`every layout setting changes the app column (${windowLabel})`, () => {
    it("uses the canonical plan with unique entries and disjoint silence lists", () => {
      const ids = runOf().plan.map((entry) => entry.id);
      const expectedIds = sweepPlan().map((entry) => entry.id);
      expect(ids).toEqual(expectedIds);
      expect(new Set(ids).size).toBe(ids.length);

      const allLists = [
        ...EXPECTED_SILENT,
        ...SILENT_IN_SAMPLE_WINDOW,
        ...SILENT_IN_TASK_WINDOW,
      ];
      const overlapping: string[] = [];
      for (const entry of runOf().plan) {
        const matched = allLists
          .filter((exemption) => exemption.matches(entry))
          .map((exemption) => exemption.id);
        if (matched.length > 1) {
          overlapping.push(`${entry.id}: ${matched.join(", ")}`);
        }
      }
      expect(overlapping).toEqual([]);
    });

    it("noise control: two signatures with no write between them are equal", () => {
      const run = runOf();
      const drifted = run.idle.filter(
        (signature) => signature !== run.pristine,
      );
      expect(drifted.length, `${windowKind} drifted while idle`).toBe(0);
      // A write of the layout the stores already hold re-renders every
      // subscriber and must leave the HTML exactly as it was.
      expect(
        sameSignature(run.nullWrite, run.pristine),
        `${windowKind} changed on a write that changes nothing`,
      ).toBe(true);
    });

    it("warm-up is exhaustive: a second pass over every write leaves the pristine column as the first did", () => {
      const run = runOf();
      expect(
        sameSignature(run.warmed, run.pristine),
        `${windowKind} was still changing after its first warm-up pass`,
      ).toBe(true);
    });

    it("noise control, per entry: nothing moved between the baseline and a second look at it", () => {
      const unsteady = runOf()
        .results.filter((result) => !result.baselineHeld)
        .map((result) => `${windowKind}: ${result.entry.id}`);
      expect(unsteady).toEqual([]);
    });

    extraAssertions?.(runOf);

    it("every write changed the stored layout", () => {
      const unstored = runOf()
        .results.filter((result) => !result.stored)
        .map((result) => sweepEntryName(result.entry));
      expect(unstored).toEqual([]);
    });

    it(`every setting value changes the ${windowLabel}, or is a typed exemption`, () => {
      const silent = runOf()
        .results.filter(
          (result) => !result.changed && exemptionFor(result.entry) === null,
        )
        .map((result) => `no visible effect: ${sweepEntryName(result.entry)}`);
      expect(silent).toEqual([]);
    });

    it("every exemption is exact: it matches something, and that something is silent", () => {
      const stale: string[] = [];
      for (const exemption of exemptions) {
        const matched = runOf().results.filter((result) =>
          exemption.matches(result.entry),
        );
        if (matched.length === 0) {
          stale.push(`${exemption.id}: matches no entry`);
        }
        for (const result of matched) {
          if (result.changed) {
            stale.push(
              `${exemption.id}: ${sweepEntryName(result.entry)} changed the ${windowKind} window`,
            );
          }
        }
      }
      expect(stale).toEqual([]);
    });

    it("sweeps more settings than the old driver's floor", () => {
      expect(runOf().results.length).toBeGreaterThan(60);
      const counts = sweepCounts(runOf().plan);
      expect([...counts.values()].every((count) => count > 0)).toBe(true);
    });
  });

  return runOf;
}
