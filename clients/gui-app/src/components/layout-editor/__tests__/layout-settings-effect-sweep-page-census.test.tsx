import { act } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  resetToShippedLayout,
  stopSweep,
  type SweepMount,
} from "@/components/layout-editor/__tests__/layout-sweep-fixtures";
import { mountSweepSettingsPanel } from "@/components/layout-editor/__tests__/layout-sweep-harness";
import {
  buttonControl,
  checkControl,
  orderControl,
  radioControl,
  switchControl,
  type SweepEntry,
  type SweepStep,
} from "@/components/layout-editor/__tests__/layout-sweep-plan";
import {
  installSweepEnvironment,
  sweepPlan,
} from "@/components/layout-editor/__tests__/layout-sweep-run";
import type { FineTuneRowFacts } from "@/components/layout-editor/inspector/rows/fine-tune-row";
import { LAYOUT_REGIONS } from "@/components/layout-editor/regions/layout-regions";
import type { AnyGrammarRow } from "@/components/layout-editor/regions/region-facts";
import { LAYOUT_MEMBERS } from "@/components/settings/panels/layout-settings.definitions";
import {
  asBarRegionId,
  DEFAULT_ARRANGEMENT,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import { getLayoutSnapshot } from "@/stores/layout/layout-store";

/**
 * THE LAYOUT SWEEP PLAN IS HELD TO THE REGISTRIES AND TO THE REAL
 * SETTINGS > LAYOUT PAGE, in jsdom.
 *
 * Paired with `layout-settings-effect-sweep.test.tsx` (the sample workspace)
 * and `layout-settings-effect-sweep-task-window.test.tsx` (a task's window).
 */

installSweepEnvironment();

interface Sweep {
  readonly kind: "swept";
}

interface NotSwept {
  readonly kind: "not-swept";
  readonly why: string;
}

interface Heading {
  readonly kind: "heading";
  readonly why: string;
}

const SWEPT: Sweep = { kind: "swept" };

function notSwept(why: string): NotSwept {
  return { kind: "not-swept", why };
}

function heading(why: string): Heading {
  return { kind: "heading", why };
}

type LayoutDefinitionKey = keyof typeof LAYOUT_MEMBERS;

/**
 * Every row and card of the Layout tab's own definitions: swept, a heading
 * (a card's name, whose rows are the settings and are swept as themselves), or
 * not swept with the reason. A `Record`, so a definition added to the page is a
 * compile error here until someone decides which of the three it is; the
 * runtime check below holds each answer to what the plan really covers and to
 * the definition's own `kind`.
 */
const DEFINITION_SWEEP: Record<
  LayoutDefinitionKey,
  Sweep | NotSwept | Heading
> = {
  customizeEntry: notSwept(
    "a button that opens the layout editor on a sample workspace: it navigates and writes no setting",
  ),
  presets: SWEPT,
  topBar: heading("the Task tabs card; its rows are swept as themselves"),
  tabStripPlacement: SWEPT,
  sideTabView: SWEPT,
  taskTabLayout: SWEPT,
  sidebar: heading("the Sidebar card; its rows are swept as themselves"),
  sidebarSide: SWEPT,
  sidebarStartCollapsed: SWEPT,
  taskTitleActions: SWEPT,
  resourceReadings: SWEPT,
  chat: heading("the Chat card; its rows are swept as themselves"),
  readingWidth: SWEPT,
  agent: heading("the Agent card; its row is swept as itself"),
  highlightUnread: SWEPT,
  composer: heading("the Composer card; its rows are swept as themselves"),
  toolbarStyle: SWEPT,
  statusBar: heading(
    "the Usage and resources card; its rows are swept as themselves",
  ),
  mobileFooter: notSwept(
    "the row exists only where the phone layout is drawn (isMobileFooterRowAvailable: the installed app, or a browser tab below 768px), and it decides what draws only there; this composition is a desktop window, so there is no control to operate and nothing to draw",
  ),
  resetLayout: SWEPT,
  resetLayoutAction: SWEPT,
};

/**
 * Every field of an arrangement: swept, or not swept with the reason. A
 * `Record` over the type's own keys, so a field added to the arrangement is a
 * compile error here; the runtime check reads the shipped arrangement's keys
 * as well, for a field that reaches the object without reaching the type.
 */
const ARRANGEMENT_SWEEP: Record<keyof LayoutArrangement, Sweep | NotSwept> = {
  dock: SWEPT,
  toolbarLeft: SWEPT,
  toolbarRight: SWEPT,
  rail: SWEPT,
  usageProviders: SWEPT,
  hiddenProviders: SWEPT,
  providerLimits: notSwept(
    "edited on a provider's own page in Settings > Providers, not on this one; its control is held by provider-limits-choose.test.tsx",
  ),
  shownProfiles: notSwept(
    "written by the usage popover's account checklist and by the Profiles list's eyes for a provider's profiles, and it changes what draws only for a provider with more than one account: this host lists no second account, so neither control exists here and no selection could change the column",
  ),
  usageHost: SWEPT,
  usageSide: SWEPT,
  resourceHost: SWEPT,
  resourceSide: SWEPT,
  minimapSide: SWEPT,
  statusBarParked: SWEPT,
  pinnedContextFieldOrder: SWEPT,
  mobileFooter: notSwept(
    "see the mobileFooter row: only the phone layout offers it, and it decides the status bar only there",
  ),
  dividerSeq: SWEPT,
  tabStripPlacement: SWEPT,
  sidebarSide: SWEPT,
  sidebarStartCollapsed: SWEPT,
  taskTitleActions: SWEPT,
  sideTabView: SWEPT,
  taskTabLayout: SWEPT,
  highlightUnread: SWEPT,
  readingWidth: SWEPT,
  wideReadingWidthPx: SWEPT,
};

/**
 * The grammar's row kinds and control kinds, and how the plan sweeps each.
 * `Record`s over the registry's own unions: a new kind is a compile error until
 * the plan has a way to write it.
 */
type GrammarRowKind = AnyGrammarRow["kind"];
type ControlSpecKind = FineTuneRowFacts["control"]["kind"];

const GRAMMAR_ROW_SWEEP: Record<GrammarRowKind, string> = {
  "position-host": "region-position: one entry per unchecked spot",
  "position-side": "region-position: the minimap's unchecked side",
  "position-order":
    "order-list: the group's list, its first movable row down and its second up",
  style: "region-style: one entry per unchecked example",
  "fine-tune": "region-fine-tune: one entry per control option",
  children: "provider-display: the Profiles list's provider eyes",
};

const CONTROL_SPEC_SWEEP: Record<ControlSpecKind, string> = {
  switch: "toggled",
  segment: "each unchecked option",
  checks: "each box toggled, after the switch it needs is on",
  "field-checks": "each option toggled, never the last one left on",
};

/** Regions whose one display control does not exist, and why. */
const NO_DISPLAY_CONTROL: ReadonlyArray<{
  readonly region: string;
  readonly why: string;
}> = [
  {
    region: "model",
    why: "the model picker always draws (it also owns the picker shortcut): it has a Style and a Reasoning control and no Shown or size (G6)",
  },
];

/** Region controls the plan does not write, each with the reason. Empty is the goal. */
const NOT_SWEPT_REGION_CONTROLS: ReadonlyArray<{
  readonly identity: string;
  readonly why: string;
}> = [
  {
    identity: "display:railBots",
    why: "Bots always stays shown, so its Hidden is disabled and no write reaches it; its other options are what it already is",
  },
];

function coveredIdentities(
  plan: ReadonlyArray<SweepEntry>,
): ReadonlySet<string> {
  return new Set(plan.flatMap((entry) => entry.covers));
}

/**
 * What the region registry says has a control, walked straight off the
 * registry - not off the plan builder's own list of regions - so a region the
 * builder never visits is still asked for.
 */
function registryIdentities(): ReadonlyArray<string> {
  const identities: string[] = [];
  for (const region of Object.values(LAYOUT_REGIONS)) {
    if (!NO_DISPLAY_CONTROL.some((entry) => entry.region === region.id)) {
      identities.push(`display:${region.id}`);
    }
    const rows: ReadonlyArray<AnyGrammarRow> = region.rows;
    for (const row of rows) {
      switch (row.kind) {
        case "position-host":
          if (asBarRegionId(region.id) !== null) {
            identities.push(`position-host:${region.id}`);
          }
          break;
        case "position-side":
          identities.push(`position-side:${region.id}`);
          break;
        case "position-order":
          identities.push(`order:${row.group}`);
          break;
        case "style":
          identities.push(`style:${region.id}:${row.key}`);
          break;
        case "children":
          identities.push("order:usageProviders", "provider-display");
          break;
        case "fine-tune":
          for (const detail of row.rows) {
            identities.push(`fine-tune:${region.id}:${detail.id}`);
          }
          break;
        default:
          throw new Error(
            `${region.id} has a grammar row the guard does not know`,
          );
      }
    }
  }
  return [...new Set(identities)];
}

/** The identities a plan may name that are not region controls at all. */
const NON_REGION_COVERS: ReadonlyArray<string> = ["rail:divider", "rail:stack"];

function definitionKeys(): ReadonlyArray<LayoutDefinitionKey> {
  return Object.keys(LAYOUT_MEMBERS).filter(
    (key): key is LayoutDefinitionKey => key in LAYOUT_MEMBERS,
  );
}

function arrangementKeys(): ReadonlyArray<keyof LayoutArrangement> {
  return Object.keys(DEFAULT_ARRANGEMENT).filter(
    (key): key is keyof LayoutArrangement => key in DEFAULT_ARRANGEMENT,
  );
}

// ── The real page's controls ────────────────────────────────────────────────

/** A row-less control: a surface-level row sits in no sortable row. */
const NO_ROW = "-";

interface PageControl {
  readonly node: HTMLElement;
  /** Operable now, and not the option already checked. */
  readonly live: boolean;
  readonly checked: boolean;
}

function operable(node: HTMLElement): boolean {
  if (node.hasAttribute("disabled") || node.hasAttribute("data-disabled")) {
    return false;
  }
  if (node.closest("[inert]") !== null) return false;
  return node.closest("fieldset[disabled]") === null;
}

function rowIdOf(node: Element): string {
  return (
    node.closest("[data-sortable-id]")?.getAttribute("data-sortable-id") ??
    node
      .closest("[data-region-section]")
      ?.getAttribute("data-region-section") ??
    NO_ROW
  );
}

function nameOf(node: Element): string {
  return (
    node.getAttribute("aria-label") ??
    node.closest("label")?.textContent ??
    node.textContent
  ).trim();
}

const RAIL_VERBS =
  /^(Stack .* with the panel below|Unstack .*|Remove stack|Remove divider)$/;

/** The Profiles list's eyes: a provider's and a profile's, "Hide Codex" or "Show team". */
const EYE_VERBS = /^(Hide|Show) (?!all providers|other providers)/;

/**
 * Every control a person can operate on the mounted Layout tab of Appearance,
 * named as the plan names them: the driver's own inventory - each unchecked
 * option of each radio group, each switch, each checkbox, and the first movable
 * row of each ordered list moved down one and the second moved up one - plus
 * the rail's own buttons, which the driver's `[data-stack-slot]` selector (a
 * marker no production element carries any more) never found.
 */
function pageControls(root: HTMLElement): ReadonlyMap<string, PageControl> {
  const controls = new Map<string, PageControl>();
  addRadioControls(root, controls);
  addSwitchControls(root, controls);
  addCheckboxControls(root, controls);
  addButtonControls(root, controls);
  addOrderControls(root, controls);
  return controls;
}

function pageControlsForKey(
  root: HTMLElement,
  key: string,
): ReadonlyMap<string, PageControl> {
  const controls = new Map<string, PageControl>();
  if (key.startsWith("radio|")) addRadioControls(root, controls);
  else if (key.startsWith("switch|")) addSwitchControls(root, controls);
  else if (key.startsWith("check|")) addCheckboxControls(root, controls);
  else if (key.startsWith("button|")) addButtonControls(root, controls);
  else if (key.startsWith("order|")) addOrderControls(root, controls);
  else return pageControls(root);
  return controls;
}

function liveControl(node: HTMLElement): PageControl {
  return { node, live: true, checked: false };
}

function addRadioControls(
  root: HTMLElement,
  controls: Map<string, PageControl>,
): void {
  for (const group of root.querySelectorAll<HTMLElement>(
    '[role="radiogroup"]',
  )) {
    for (const option of group.querySelectorAll<HTMLElement>(
      '[role="radio"]',
    )) {
      const checked = option.getAttribute("aria-checked") === "true";
      controls.set(
        radioControl(
          rowIdOf(group),
          group.getAttribute("aria-label") ?? "",
          nameOf(option),
        ),
        { node: option, live: !checked && operable(option), checked },
      );
    }
  }
}

function addSwitchControls(
  root: HTMLElement,
  controls: Map<string, PageControl>,
): void {
  for (const node of root.querySelectorAll<HTMLElement>('[role="switch"]')) {
    if (!operable(node)) continue;
    controls.set(switchControl(rowIdOf(node), nameOf(node)), liveControl(node));
  }
}

function addCheckboxControls(
  root: HTMLElement,
  controls: Map<string, PageControl>,
): void {
  for (const node of root.querySelectorAll<HTMLElement>('[role="checkbox"]')) {
    if (!operable(node)) continue;
    const label =
      node.getAttribute("aria-label") ??
      node.closest("label")?.textContent ??
      root.ownerDocument.querySelector(`label[for="${node.id}"]`)
        ?.textContent ??
      "";
    controls.set(checkControl(rowIdOf(node), label.trim()), liveControl(node));
  }
}

function addButtonControls(
  root: HTMLElement,
  controls: Map<string, PageControl>,
): void {
  for (const node of root.querySelectorAll<HTMLElement>(
    "button:not([role='switch']):not([role='checkbox'])",
  )) {
    if (!operable(node)) continue;
    const name = nameOf(node);
    if (
      RAIL_VERBS.test(name) ||
      EYE_VERBS.test(name) ||
      name === "Add divider"
    ) {
      controls.set(buttonControl(rowIdOf(node), name), liveControl(node));
    }
  }
}

/** The first movable row of each ordered list moved down, the second moved up. */
function addOrderControls(
  root: HTMLElement,
  controls: Map<string, PageControl>,
): void {
  for (const list of root.querySelectorAll<HTMLElement>(
    '[role="group"][aria-label]',
  )) {
    const label = list.getAttribute("aria-label");
    if (label === null) continue;
    const rows = [
      ...list.querySelectorAll<HTMLElement>("[data-sortable-id]"),
    ].filter(
      (candidate) =>
        candidate.closest('[role="group"]') === list &&
        candidate.querySelector(":scope > [data-row-line] [data-row-grip]") !==
          null,
    );
    rows.slice(0, 2).forEach((row, index) => {
      const grab = row.querySelector<HTMLElement>(
        ":scope > [data-row-line] [data-row-grab]",
      );
      const id = row.getAttribute("data-sortable-id");
      if (grab === null || id === null) return;
      controls.set(
        orderControl(label, id, index === 0 ? "down" : "up"),
        liveControl(grab),
      );
    });
  }
}

/** Opens every row's disclosure and the providers' Show all, until none is left closed. */
async function openEveryDisclosure(panel: SweepMount): Promise<void> {
  const attempted = new Set<HTMLElement>();
  for (let pass = 0; pass < 8; pass += 1) {
    const closed = [
      ...panel
        .root()
        .querySelectorAll<HTMLElement>(
          '[data-sortable-id] > [data-row-line] [aria-expanded="false"], button[aria-expanded="false"]',
        ),
    ].filter(
      (node) =>
        !attempted.has(node) &&
        operable(node) &&
        (node.hasAttribute("data-row-grab") ||
          node.textContent.trim().startsWith("Show all providers")),
    );
    if (closed.length === 0) return;
    for (const node of closed) attempted.add(node);
    await panel.apply(() => {
      for (const node of closed) node.click();
    });
  }
}

function resetPageToGivenSync(given: ReadonlyArray<SweepStep>): void {
  act(() => {
    resetToShippedLayout();
    for (const step of given) {
      step.run();
    }
  });
}

/** What the page offers after `given`, from the shipped layout, everything open. */
async function pageAfter(
  panel: SweepMount,
  given: ReadonlyArray<SweepStep>,
): Promise<ReadonlyMap<string, PageControl>> {
  resetPageToGivenSync(given);
  await openEveryDisclosure(panel);
  return pageControls(panel.root());
}

/** Operates a page control the way a person does: a press, or Alt+Arrow on a row. */
function operatePageControl(key: string, node: HTMLElement): void {
  act(() => {
    if (key.startsWith("order|")) {
      node.focus();
      node.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: key.endsWith("|down") ? "ArrowDown" : "ArrowUp",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      return;
    }
    node.click();
  });
}

/** The element an entry stands for on the page: its control, or a preset's card. */
async function elementForEntry(
  panel: SweepMount,
  entry: SweepEntry,
): Promise<{ readonly key: string; readonly node: HTMLElement } | null> {
  resetPageToGivenSync(entry.given);
  const control = entry.controls.at(0);
  if (control !== undefined) {
    let found = pageControlsForKey(panel.root(), control).get(control);
    if (found === undefined) {
      await openEveryDisclosure(panel);
      found = pageControlsForKey(panel.root(), control).get(control);
    }
    return found === undefined ? null : { key: control, node: found.node };
  }
  if (entry.source === "preset") {
    const card = panel
      .root()
      .querySelector<HTMLElement>(
        `[data-preset="${entry.id.slice("preset:".length)}"]`,
      );
    return card === null ? null : { key: entry.id, node: card };
  }
  return null;
}

function givenKey(entry: SweepEntry): string {
  return entry.given.map((step) => step.label).join(" > ");
}

function computeMirroredLayouts(
  entries: ReadonlyArray<SweepEntry>,
): ReadonlyMap<string, string> {
  const snapshots = new Map<string, string>();
  for (const entry of entries) {
    if (entry.mirrors === null) continue;
    resetToShippedLayout();
    for (const step of entry.given) {
      step.run();
    }
    entry.write.run();
    snapshots.set(entry.id, JSON.stringify(getLayoutSnapshot()));
  }
  resetToShippedLayout();
  return snapshots;
}

const CENSUS_TIMEOUT_MS = 60_000;

describe("the plan is held to the registries and to the real page", () => {
  let currentPlan: ReadonlyArray<SweepEntry> = [];
  let mirroredLayouts: ReadonlyMap<string, string> = new Map();
  const pages = new Map<string, ReadonlyMap<string, PageControl>>();
  let panel: SweepMount | null = null;

  const plan = (): ReadonlyArray<SweepEntry> => currentPlan;

  beforeAll(async () => {
    currentPlan = sweepPlan();
    // Captured before the panel mounts so store writes do not render 41 times.
    mirroredLayouts = computeMirroredLayouts(currentPlan);
    const opened = await mountSweepSettingsPanel();
    panel = opened;
    const states = new Map<string, ReadonlyArray<SweepStep>>([["", []]]);
    for (const entry of currentPlan) states.set(givenKey(entry), entry.given);
    for (const [key, given] of states) {
      // Copied out: the elements are live, and only their keys are compared.
      pages.set(key, new Map(await pageAfter(opened, given)));
    }
  }, CENSUS_TIMEOUT_MS);

  afterAll(async () => {
    await stopSweep();
    panel?.unmount();
  });

  it("every settings definition is swept, a heading, or typed as not swept", () => {
    expect(Object.keys(DEFINITION_SWEEP).sort()).toEqual(
      [...definitionKeys()].sort(),
    );
    const covered = coveredIdentities(plan());
    const wrong: string[] = [];
    for (const key of definitionKeys()) {
      const answer = DEFINITION_SWEEP[key];
      const isCovered = covered.has(`definition:${key}`);
      const kind = LAYOUT_MEMBERS[key].kind;
      if (answer.kind === "swept" && !isCovered)
        wrong.push(`${key}: swept, but no entry covers it`);
      if (answer.kind !== "swept" && isCovered)
        wrong.push(`${key}: ${answer.kind}, yet an entry covers it`);
      if (answer.kind === "heading" && kind !== "group")
        wrong.push(`${key}: a heading that is not a group`);
      if (answer.kind === "not-swept" && kind !== "row")
        wrong.push(`${key}: not swept, but it is a ${kind}`);
    }
    expect(wrong).toEqual([]);
  });

  it("every arrangement field is swept or typed as not swept", () => {
    expect(Object.keys(ARRANGEMENT_SWEEP).sort()).toEqual(
      [...arrangementKeys()].sort(),
    );
    const covered = coveredIdentities(plan());
    const wrong: string[] = [];
    for (const key of arrangementKeys()) {
      const answer = ARRANGEMENT_SWEEP[key];
      const isCovered = covered.has(`arrangement:${key}`);
      if (answer.kind === "swept" && !isCovered)
        wrong.push(`${key}: swept, but no entry covers it`);
      if (answer.kind === "not-swept" && isCovered)
        wrong.push(`${key}: not swept, yet an entry covers it`);
    }
    expect(wrong).toEqual([]);
  });

  it("every region control the registry declares is covered or typed as not swept", () => {
    const covered = coveredIdentities(plan());
    const declared = registryIdentities();
    const untyped = declared.filter(
      (identity) =>
        !covered.has(identity) &&
        !NOT_SWEPT_REGION_CONTROLS.some((entry) => entry.identity === identity),
    );
    expect(untyped).toEqual([]);
    // And the plan names nothing the registry does not have.
    const phantom = [...covered].filter(
      (identity) =>
        /^(display|position-host|position-side|style|fine-tune|order|provider-display)/.test(
          identity,
        ) &&
        !declared.includes(identity) &&
        !NON_REGION_COVERS.includes(identity),
    );
    expect(phantom).toEqual([]);
    // Nothing is typed as not swept while a plan entry sweeps it.
    expect(
      NOT_SWEPT_REGION_CONTROLS.filter((entry) => covered.has(entry.identity)),
    ).toEqual([]);
    expect(Object.keys(GRAMMAR_ROW_SWEEP).length).toBeGreaterThan(0);
    expect(Object.keys(CONTROL_SPEC_SWEEP).length).toBeGreaterThan(0);
  });

  it("every control an entry stands for is on the real page, operable, in the state the entry puts it in", () => {
    const missing: string[] = [];
    for (const entry of plan()) {
      const page = pages.get(givenKey(entry));
      for (const control of entry.controls) {
        if (page?.get(control)?.live !== true)
          missing.push(`${entry.id}: ${control}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every control on the real page has an entry, or is typed as not swept", () => {
    const stoodFor = new Set(plan().flatMap((entry) => entry.controls));
    // A radio some state of the page draws as CHECKED is a value that state
    // starts from: seen from another state it is the way back to it, the mirror
    // of a write the plan already makes, not a control of its own. The shipped
    // page has no such allowance: everything live there is swept.
    const startingValues = new Set(
      [...pages.values()].flatMap((page) =>
        [...page].filter(([, control]) => control.checked).map(([key]) => key),
      ),
    );
    const unswept: string[] = [];
    for (const [state, page] of pages) {
      for (const [key, control] of page) {
        if (!control.live || stoodFor.has(key)) continue;
        if (state !== "" && startingValues.has(key)) continue;
        unswept.push(key);
      }
    }
    expect([...new Set(unswept)].sort()).toEqual([]);
  });

  it(
    "every writer the plan re-states writes exactly what the page's own control writes",
    async () => {
      const opened = panel;
      if (opened === null) throw new Error("the settings panel did not mount");
      const mirrored = plan().filter((entry) => entry.mirrors !== null);
      expect(mirrored.length).toBeGreaterThan(0);
      const differ: string[] = [];
      for (const entry of mirrored) {
        const target = await elementForEntry(opened, entry);
        if (target === null) {
          differ.push(`${entry.id}: no control on the page to operate`);
          continue;
        }
        operatePageControl(target.key, target.node);
        const viaPage = JSON.stringify(getLayoutSnapshot());
        if (viaPage !== mirroredLayouts.get(entry.id)) {
          differ.push(`${entry.id} (re-states ${entry.mirrors ?? ""})`);
        }
      }
      expect(differ).toEqual([]);
    },
    CENSUS_TIMEOUT_MS,
  );
});
