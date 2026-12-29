// The harness `local-pick-computer-away.test.tsx` and
// `team-computer-drop.test.tsx` share: the account's computers, the team
// page's `environment.host.list` answers, the Host page mounted the way
// Settings mounts it, the window's saved record, and a frame-level observer
// of the page. The test files register the `vi.mock` calls of
// `local-pick-computer-away-mocks`.
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { expect, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  mountTeamPage,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  reachableHost,
  teamEnvironments,
} from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { HostRpcRegistry } from "@/lib/host";
import {
  environmentPickValue,
  PERSONAL_PICK,
} from "@/lib/settings-environment-pages";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import {
  browserTabId,
  resetBrowserTabIdentityForTesting,
} from "@/lib/browser-tab-identity";
import { persistKey } from "@/lib/persist/keys";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { hostBinding, world } from "./local-pick-computer-away-mocks";
import { HostPageTree } from "./host-page-tree";

hostBinding.useEffectiveHostId = () =>
  useSelectionAuthorityStore((state) => state.effectiveHostId);
hostBinding.useWindowClient = requireTeamHostClient;

export const WINDOW_HOST_ID = mockLocalHostEntry.hostId;
export const AWAY_HOST_ID = "host-g";
export const AWAY_HOST_NAME = "G name";
export const PERSONAL_ENV = "env-personal";
export const RELAY_BASE_URL = "wss://relay.example.test/attach";
export const SECONDS = 1000;

// Every method a development computer's pages read, and no
// `environment.secrets.*`.
export const DEVELOPMENT_MANIFEST = Object.fromEntries(
  [
    "environment.status",
    "environment.list",
    "environment.review",
    "providers.list",
    "config.shell.get",
    "config.shell.set",
    "config.shell.listDetected",
    "config.shell.probe",
    "config.env.list",
    "config.env.set",
    "config.env.delete",
    "host.status",
  ].map((method) => [method, { major: 1, minor: 3 }]),
);

const REGION_MANIFEST = {
  ...DEVELOPMENT_MANIFEST,
  ...Object.fromEntries(
    [
      "config.browser.get",
      "config.browser.set",
      "environment.setup.get",
      "environment.setup.put",
      "environment.setup.attempts",
      "environment.setup.retry",
    ].map((method) => [method, { major: 1, minor: 3 }]),
  ),
};

export function recordRegionManifests(): void {
  recordNegotiatedHostManifest(WINDOW_HOST_ID, REGION_MANIFEST);
  recordNegotiatedHostManifest(AWAY_HOST_ID, REGION_MANIFEST);
}

export function listItem(
  hostId: string,
  connectivity: HostListItem["status"]["connectivity"],
): HostListItem {
  return {
    hostId,
    displayName: hostId === AWAY_HOST_ID ? AWAY_HOST_NAME : "window-box",
    platform: "Ubuntu",
    kind: "personal",
    publicKey: `pk-${hostId}`,
    createdAt: "2026-07-01T12:00:00.000Z",
    status: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: hostId === AWAY_HOST_ID ? world.awayAppVersion : "1.4.2",
      // Recent enough that an `offline` verdict is still inside the relay
      // fuse grace: the entry stays dialable though the list shows Offline.
      lastSeenAt: new Date(Date.now() - 60 * SECONDS).toISOString(),
    },
    updatePolicy: "manual",
  };
}

export function personalStatusHandler(
  broker: "moved" | "local",
): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.status": () =>
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: broker, broker, room: broker },
        consent:
          broker === "moved" ? { acceptedAt: 1, planHash: "plan-1" } : null,
        setup: null,
      }),
    "environment.review": () => ({
      shownAt: null,
      acknowledgedAt: null,
      evidence: { version: null, at: null },
      entries: [],
    }),
  };
}

/** Personal's directory entry, which names the environment a secrets call addresses. */
export const PERSONAL_ENVIRONMENT = {
  environmentId: PERSONAL_ENV,
  ownerKind: "user" as const,
  ownerId: "user-me",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner" as const,
  kind: "personal" as const,
  hostCount: 1,
  providerHandle: null,
};

export function mountWindowHost(
  handlers: MockHandlerMap<HostRpcRegistry>,
): TeamPageHarness {
  return mountTeamPage(
    { kind: "host" },
    { "environment.list": () => ({ environments: [] }), ...handlers },
  );
}

// ---------------------------------------------------------------------------
// The team's Host page
// ---------------------------------------------------------------------------

export const TEAM_ID = "env-team-t";
export const OTHER_TEAM_ID = "env-team-u";
export const TEAM_KEY = environmentPickValue({
  kind: "team",
  environmentId: TEAM_ID,
});
export const TEAM_PICK = { kind: "team", environmentId: TEAM_ID } as const;
export const OTHER_HOST_ID = "host-d";
export const OTHER_HOST_NAME = "D name";
export const CHOICE = { hostId: AWAY_HOST_ID, name: AWAY_HOST_NAME };
export const SAVED_CHOICE = { environment: TEAM_KEY, ...CHOICE };
/** What every configuration but the team under test keeps running. */
const UNDISTURBED_MEMBERS = [AWAY_HOST_ID, OTHER_HOST_ID];

export interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

export function deferred(): Deferred {
  let resolve: (() => void) | null = null;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return {
    promise,
    resolve: () => {
      if (resolve === null) throw new Error("the deferred was not created");
      resolve();
    },
  };
}

/** One answer of the team's `environment.host.list`, and when it was asked and given. */
export interface TeamRead {
  /** The members it names, or the error the read fails with. */
  readonly result: readonly string[] | Error;
  /** Holds the answer until it settles; `null` answers at once. */
  readonly gate: Promise<void> | null;
  /** Settles when the cloud first receives the request. */
  readonly started: Deferred;
  /** Settles when the cloud's handler has answered or failed. */
  readonly finished: Deferred;
}

export function teamRead(
  result: readonly string[] | Error,
  gate: Promise<void> | null,
): TeamRead {
  return { result, gate, started: deferred(), finished: deferred() };
}

interface ListAnswer {
  members: ReadonlySet<string>;
  /** What Personal's list names. */
  personalMembers: ReadonlySet<string>;
  /** Computers the cloud's row calls not reachable. */
  unreachable: ReadonlySet<string>;
  /** Answers every read of the team's list while set; `members` otherwise. */
  current: TeamRead | null;
}

/**
 * What the cloud's `environment.host.list` answers for the team under test.
 * Personal and the second team keep running both computers unless a case
 * says otherwise, so a read of the wrong one names G while the team does not.
 */
export const listAnswer: ListAnswer = {
  members: new Set(),
  personalMembers: new Set(UNDISTURBED_MEMBERS),
  unreachable: new Set(),
  current: null,
};
const pageWatchers: Array<() => void> = [];

export function resetAwayFixture(): void {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
  world.registry = [];
  world.directory = [];
  world.leases = [];
  world.activeHostId = null;
  world.localHostId = null;
  useSelectionAuthorityStore.getState().reset();
  useSettingsHostScopeStore.getState().reset();
  window.localStorage.clear();
  world.clients.clear();
  world.options = null;
  world.listsFailed = false;
  world.awayAppVersion = "1.4.2";
  world.minimumHostVersion = "0.0.0";
  world.localService = undefined;
  world.localHostSettingUp = false;
  listAnswer.members = new Set();
  listAnswer.personalMembers = new Set(UNDISTURBED_MEMBERS);
  listAnswer.unreachable = new Set();
  listAnswer.current = null;
  for (const stop of pageWatchers) stop();
  pageWatchers.length = 0;
  vi.useRealTimers();
  window.sessionStorage.clear();
  resetBrowserTabIdentityForTesting();
}

/**
 * The account's computers: the window's own, D, and G when `awayListed`,
 * listed in `awayConnectivity`.
 */
export function setAccountComputers(input: {
  readonly awayListed: boolean;
  readonly awayConnectivity: HostListItem["status"]["connectivity"];
}): void {
  const other = {
    ...listItem(OTHER_HOST_ID, "connectable"),
    displayName: OTHER_HOST_NAME,
  };
  const listed = input.awayListed
    ? [listItem(AWAY_HOST_ID, input.awayConnectivity), other]
    : [other];
  world.registry = [listItem(WINDOW_HOST_ID, "connectable"), ...listed];
  world.directory = [
    mockLocalHostEntry,
    ...listed.map((item) => hostListItemToDirectoryEntry(item, RELAY_BASE_URL)),
  ];
  world.activeHostId = WINDOW_HOST_ID;
  world.options = null;
}

export function answerMembers(...hostIds: readonly string[]): void {
  listAnswer.members = new Set(hostIds);
}

export function answerPersonalMembers(...hostIds: readonly string[]): void {
  listAnswer.personalMembers = new Set(hostIds);
}

function teamRow(environmentId: string, label: string) {
  return {
    ...teamEnvironments.environments[0],
    environmentId,
    label,
    ownerId: `owner-${environmentId}`,
    roomId: `room-${environmentId}`,
  };
}

export interface HostPageBuild {
  readonly section: SettingsSectionId | null;
  readonly seed: boolean;
  /** The window's persistence, as a reload and a live window have it. */
  readonly bridge: boolean;
}

/** `bridge` is the default for the trees that do not say. */
export function mountHostPage(bridge: boolean): {
  readonly harness: TeamPageHarness;
  readonly build: (input: HostPageBuild) => ReactNode;
  readonly tree: () => ReactNode;
  readonly bridgeOnlyTree: () => ReactNode;
  readonly seededTree: () => ReactNode;
  readonly generalTree: () => ReactNode;
} {
  const harness = mountWindowHost({
    ...personalStatusHandler("moved"),
    "environment.list": () => ({
      environments: [
        PERSONAL_ENVIRONMENT,
        teamRow(TEAM_ID, "Team T"),
        teamRow(OTHER_TEAM_ID, "Team U"),
      ],
    }),
    "environment.host.list": async (params) => {
      const team = params.environmentId === TEAM_ID;
      const read = team ? listAnswer.current : null;
      let members: readonly string[] = UNDISTURBED_MEMBERS;
      if (read !== null) {
        read.started.resolve();
        try {
          if (read.gate !== null) await read.gate;
          if (read.result instanceof Error) throw read.result;
          members = read.result;
        } finally {
          read.finished.resolve();
        }
      } else if (team) members = [...listAnswer.members];
      if (params.environmentId === PERSONAL_ENV) {
        members = [...listAnswer.personalMembers];
      }
      return {
        hosts: members.map((hostId) => ({
          ...reachableHost,
          hostId,
          hostLabel: hostId,
          reachable: !listAnswer.unreachable.has(hostId),
        })),
      };
    },
  });
  const build = (input: HostPageBuild): ReactNode =>
    createElement(HostPageTree, {
      harness,
      section: input.section,
      seedTeam: input.seed ? TEAM_ID : null,
      bridge: input.bridge,
    });
  return {
    harness,
    build,
    tree: () => build({ section: "host", seed: false, bridge }),
    bridgeOnlyTree: () => build({ section: null, seed: false, bridge }),
    seededTree: () => build({ section: "host", seed: true, bridge }),
    generalTree: () => build({ section: "general", seed: false, bridge }),
  };
}

export function chosenInside(): Readonly<Record<string, unknown>> {
  return useSettingsHostScopeStore.getState().hostByEnvironment;
}

/** The saved record's name for one window of the signed-in account. */
export function recordNameOf(windowId: string): string {
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  return settingsEnvironmentPickKey(userId, windowId);
}

/** The computer a window saved for its next reload; `null` when none. */
export function savedHostOf(windowId: string): unknown {
  const raw = window.localStorage.getItem(recordNameOf(windowId));
  const parsed: unknown = raw === null ? null : JSON.parse(raw);
  const state: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "state")
      : null;
  if (typeof state !== "object" || state === null) {
    throw new Error("the window saved no record");
  }
  return Reflect.get(state, "host");
}

/** The computer this window saved for its next reload; `null` when none. */
export function savedHost(): unknown {
  return savedHostOf(browserTabId());
}

/** A window the bridge is already saving for, as it is after sign-in. */
export function pickTeamShowing(choice: typeof CHOICE): void {
  useSettingsEnvironmentPickStore.getState().setPick(TEAM_PICK);
  useSettingsHostScopeStore.setState({
    hostByEnvironment: { [TEAM_KEY]: choice },
  });
}

/** Saves what a window leaves for its reload: the team pick and its chosen computer. */
export function saveRestorableChoice(windowId: string): void {
  window.localStorage.setItem(
    recordNameOf(windowId),
    JSON.stringify({
      state: {
        pick: TEAM_PICK,
        host: { environment: TEAM_KEY, ...CHOICE },
      },
      version: 1,
    }),
  );
}

/** The name the Overview's identity card heads, which is the computer it shows. */
export function shownHostName(): string | null {
  const card = screen.queryByTestId("host-identity-card");
  if (card === null) return null;
  return within(within(card).getByTestId("host-identity-name-row")).getByRole(
    "heading",
    { level: 2 },
  ).textContent;
}

export async function showsHost(name: string): Promise<void> {
  await waitFor(() => {
    expect(shownHostName()).toBe(name);
  });
}

export function expectTeamPicked(): void {
  expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
  expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
}

/** What the page rendered, split at the moment the team's chosen computer was dropped. */
export interface PageFrames {
  /** Every "no longer here" notice, with its Forget. */
  readonly notices: readonly string[];
  /** Every computer name the Overview's identity card headed. */
  readonly hostNames: readonly string[];
  /**
   * Every added text of the host detail pane that names D, the team's other
   * computer. The list and the page's header line name every computer of the
   * team by design.
   */
  readonly mentionsOfOther: readonly string[];
  /**
   * Every time the host list marked D's row as the open one (`aria-current`),
   * which is the list's own statement of which computer the page shows.
   */
  readonly openRowsNamingOther: readonly string[];
}

/** The text a node adds inside the host detail pane, outside the list. */
function detailPaneText(node: Node): string {
  const element = node instanceof Element ? node : node.parentElement;
  if (element === null) return "";
  const selector = '[data-testid="hosts-detail-pane"]';
  if (element.closest(selector) !== null) return node.textContent ?? "";
  return Array.from(element.querySelectorAll(selector))
    .map((pane) => pane.textContent)
    .join(" ");
}

const OPEN_ROW_SELECTOR =
  '[data-testid^="hosts-list-row-"][aria-current="true"]';

/** The text of each open host-list row at or under `node` that names D. */
function openRowsNamingOther(node: Node): readonly string[] {
  const element = node instanceof Element ? node : node.parentElement;
  if (element === null) return [];
  const rows = [
    ...(element.matches(OPEN_ROW_SELECTOR) ? [element] : []),
    ...Array.from(element.querySelectorAll(OPEN_ROW_SELECTOR)),
  ];
  return rows
    .map((row) => row.textContent)
    .filter((text) => text.includes(OTHER_HOST_NAME));
}

/**
 * From now on, every appearance in the DOM of a "no longer here" notice (or
 * its Forget) and every computer name the Overview's identity card renders,
 * and of D's name in the host detail pane. `beforeDrop` is what was rendered before the
 * team's chosen computer left the store, everything when it never did.
 */
export function watchPage(): {
  readonly notices: () => readonly string[];
  readonly hostNames: () => readonly string[];
  readonly beforeDrop: () => PageFrames;
  readonly afterDrop: () => PageFrames;
} {
  const frames: { -readonly [K in keyof PageFrames]: string[] } = {
    notices: [],
    hostNames: [],
    mentionsOfOther: [],
    openRowsNamingOther: [],
  };
  let dropped: PageFrames | null = null;
  const noteName = (node: Node): void => {
    const element = node instanceof Element ? node : node.parentElement;
    if (element === null) return;
    const row =
      element.closest('[data-testid="host-identity-name-row"]') ??
      element.querySelector('[data-testid="host-identity-name-row"]');
    const name = row?.querySelector("h2")?.textContent ?? null;
    if (name !== null && name !== "") frames.hostNames.push(name);
  };
  const note = (node: Node): void => {
    const text = node.textContent ?? "";
    const named =
      node instanceof Element &&
      [
        '[data-testid="host-scope-vanished"]',
        '[data-testid="host-scope-forget-vanished"]',
      ].some(
        (selector) =>
          node.matches(selector) || node.querySelector(selector) !== null,
      );
    if (named || text.includes("is no longer here.")) frames.notices.push(text);
    const detailText = detailPaneText(node);
    if (detailText.includes(OTHER_HOST_NAME))
      frames.mentionsOfOther.push(detailText);
    frames.openRowsNamingOther.push(...openRowsNamingOther(node));
    noteName(node);
  };
  // The open marker moves by attribute: the row is already in the list.
  const noteRecord = (record: MutationRecord): void => {
    if (record.type === "attributes") {
      frames.openRowsNamingOther.push(...openRowsNamingOther(record.target));
      return;
    }
    if (record.type === "characterData") note(record.target);
    record.addedNodes.forEach(note);
  };
  const observer = new MutationObserver((records) => {
    records.forEach(noteRecord);
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-current"],
  });
  const drain = (): void => {
    observer.takeRecords().forEach(noteRecord);
  };
  // The store changes before React renders for it, so the DOM drained here is
  // still the page that showed the choice.
  const stopStore = useSettingsHostScopeStore.subscribe((state, previous) => {
    if (
      dropped !== null ||
      previous.hostByEnvironment[TEAM_KEY] === undefined ||
      state.hostByEnvironment[TEAM_KEY] !== undefined
    )
      return;
    drain();
    dropped = {
      notices: [...frames.notices],
      hostNames: [...frames.hostNames],
      mentionsOfOther: [...frames.mentionsOfOther],
      openRowsNamingOther: [...frames.openRowsNamingOther],
    };
  });
  pageWatchers.push(() => {
    observer.disconnect();
    stopStore();
  });
  return {
    notices: () => {
      drain();
      return frames.notices;
    },
    hostNames: () => {
      drain();
      return frames.hostNames;
    },
    beforeDrop: () => {
      drain();
      return dropped ?? frames;
    },
    afterDrop: () => {
      drain();
      return {
        notices: frames.notices.slice(dropped?.notices.length ?? 0),
        hostNames: frames.hostNames.slice(dropped?.hostNames.length ?? 0),
        mentionsOfOther: frames.mentionsOfOther.slice(
          dropped?.mentionsOfOther.length ?? 0,
        ),
        openRowsNamingOther: frames.openRowsNamingOther.slice(
          dropped?.openRowsNamingOther.length ?? 0,
        ),
      };
    },
  };
}

/** A live window on the team, showing G, with its choice saved. */
export async function renderLiveOnTeamShowingAway(): Promise<{
  readonly harness: TeamPageHarness;
  readonly view: RenderResult;
  readonly tree: () => ReactNode;
  readonly seededTree: () => ReactNode;
}> {
  const { harness, tree, bridgeOnlyTree, seededTree } = mountHostPage(true);
  const view = render(bridgeOnlyTree());
  pickTeamShowing(CHOICE);
  view.rerender(tree());
  await showsHost(AWAY_HOST_NAME);
  expect(savedHost()).toEqual(SAVED_CHOICE);
  return { harness, view, tree, seededTree };
}

/** From now on this browser tab is another window of the same account. */
export function becomeWindow(windowId: string): void {
  window.sessionStorage.setItem(persistKey("file-edit-recovery-tab"), windowId);
  resetBrowserTabIdentityForTesting();
}
