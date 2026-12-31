/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside the section it mounts. */
import "../../../../__tests__/test-browser-apis";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { createElement, type ReactElement, type ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRouteOf,
  settleProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { ConnectionManifest } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import {
  mountTeamPageOnPoolBuild,
  poolSource,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  LAPTOP_ID,
  refusals,
  reads,
  streamBindings,
  STUDIO_ID,
} from "./settings-cloud-sweep-record";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { M3_SURFACES } from "./settings-cloud-sweep-surfaces";
import { PhoneTheme } from "./phone-theme";
import { installPhoneViewport, restorePhoneViewport } from "./phone-viewport";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  SETTINGS_SECTIONS,
  visibleSettingsSections,
  type SettingsSection,
  type SettingsSectionGroupId,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { sandboxQueryKeys } from "@/lib/query-keys";
import {
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/**
 * Invariant of the read report: a null- or pool-bound computer-only read
 * counts only once it has run (fetching or settled), and only outside a
 * concealed body. A disabled read's render-time call, or one rendered in the
 * scope gate's hidden body, is not a read and never appears in a report.
 *
 * What "run" does and does not prove: it is the query's status, so a disabled
 * read on a key that already holds data, and a `subscribed: false` read,
 * count as run; a batched read with a `combine` shows no per-request status,
 * so each request counts as run; a stream binding has no run of its own (the
 * client is built in an effect, and a binding to no host builds none), so it
 * counts once it renders outside a concealed body. A hidden `<Activity>` does
 * not keep an enabled read idle, so only the concealed flag excludes it.
 *
 * The Settings sweep: every page of a group, mounted with the app served by
 * Traycer cloud (the process plan has a pool, and the pool is the effective
 * host) and two computers on the account - Studio, which the app can connect
 * to, and Laptop, which is registered but not connectable.
 *
 * Client resolution is the real one: the window's binding, a real
 * `HostClient`, the real routing table. A page that names a computer is sent
 * to that computer; a page that reads through the window is sent to the pool
 * or no host, and a computer's own method sent there is refused. Only the
 * account's host lists are served by a fixture.
 */

export type WindowShell = "phone" | "desktop" | "browser";

type Scenario =
  | { readonly name: "the window"; readonly kind: "window" }
  | {
      readonly name: string;
      readonly kind: "host-group" | "environment-dropdown";
      readonly hostId: string;
      readonly hostName: string;
      readonly reachable: boolean;
    };

const SCENARIOS: readonly Scenario[] = [
  { name: "the window", kind: "window" },
  ...[
    { hostId: STUDIO_ID, hostName: "Studio", reachable: true },
    { hostId: LAPTOP_ID, hostName: "Laptop", reachable: false },
  ].flatMap((computer): Scenario[] => [
    {
      name: `the Host group on ${computer.hostName}`,
      kind: "host-group",
      ...computer,
    },
    {
      name: `the Environment dropdown on ${computer.hostName}`,
      kind: "environment-dropdown",
      ...computer,
    },
  ]),
];

/** The scope a person gives a page: the Host group's pick or the dropdown's Local pick. */
function applyScenario(scenario: Scenario): void {
  if (scenario.kind === "window") return;
  if (scenario.kind === "host-group") {
    useSettingsEnvironmentPickStore.setState({
      pick: PERSONAL_PICK,
      defaultPick: PERSONAL_PICK,
    });
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: scenario.hostId,
      name: scenario.hostName,
    });
    return;
  }
  useSettingsEnvironmentPickStore.setState({
    pick: {
      kind: "local",
      hostId: scenario.hostId,
      hostName: scenario.hostName,
    },
  });
}

/**
 * The window is served by Traycer cloud: no computer has a live session, so
 * the authority names no effective computer and the pool is the serving peer.
 */
function serveFromCloud(): void {
  const authority = mountTestSelectionAuthority({ hosts: [], pool: "ready" });
  expect(authority.openPool().servingPeer).toMatchObject({ kind: "pool" });
}

function latestRegistryVersion(entry: object): {
  readonly major: number;
  readonly minor: number;
} {
  const majors = Object.keys(entry)
    .map(Number)
    .filter((n) => !Number.isNaN(n));
  const major = Math.max(...majors);
  const line: unknown = Reflect.get(entry, major);
  const minor =
    typeof line === "object" &&
    line !== null &&
    "latestMinor" in line &&
    typeof line.latestMinor === "number"
      ? line.latestMinor
      : 0;
  return { major, minor };
}

/** Studio's handshake: every method the registry names, at its current version. */
function recordStudioManifest(): void {
  const manifest: ConnectionManifest = Object.fromEntries(
    Object.entries(hostRpcRegistry).map(([method, entry]) => [
      method,
      latestRegistryVersion(entry),
    ]),
  );
  recordNegotiatedHostManifest(STUDIO_ID, manifest);
}

export const TEAM_ENVIRONMENT_ID = "env-team";
let teamListed = false;
let teamHosts: "none" | "away" = "none";

/**
 * Lists a team on the account whose configuration runs on no computer
 * ("none"), or only on Laptop, which the app cannot connect to ("away").
 */
export function listTeamEnvironment(hosts: "none" | "away"): void {
  teamListed = true;
  teamHosts = hosts;
}

const STUDIO_HOST = {
  ...reachableHost,
  hostId: STUDIO_ID,
  hostLabel: "Studio",
};
const LAPTOP_HOST = {
  ...reachableHost,
  hostId: LAPTOP_ID,
  hostLabel: "Laptop",
  reachable: false,
};

let hostListAnswer:
  | (() => Array<typeof STUDIO_HOST | typeof LAPTOP_HOST>)
  | null = null;

/**
 * Replaces what the host inventory (`environment.host.list`) answers: the hosts
 * it names, or a throw for a read that fails. Reset with each case.
 */
export function answerHostList(
  answer: () => Array<typeof STUDIO_HOST | typeof LAPTOP_HOST>,
): void {
  hostListAnswer = answer;
}

type UpdateInstallAnswer = ResponseOfMethod<
  HostRpcRegistry,
  "host.update.install"
>;

let updateInstallAnswer: (() => Promise<UpdateInstallAnswer>) | null = null;

/**
 * Answers `host.update.install` on every host for this case. Without it the
 * method has no handler, as the mock answers any unregistered method. Reset
 * with each case.
 */
export function answerUpdateInstall(
  answer: () => Promise<UpdateInstallAnswer>,
): void {
  updateInstallAnswer = answer;
}

let personalEnvironmentListed = true;

/**
 * Makes the environment list answer without a Personal row: the account has
 * never used Personal. Reset with each case.
 */
export function listNoPersonalEnvironment(): void {
  personalEnvironmentListed = false;
}

/** What the host inventory answers: the two computers, or what a listed team runs on. */
function listedHosts(): Array<typeof STUDIO_HOST | typeof LAPTOP_HOST> {
  if (hostListAnswer !== null) return hostListAnswer();
  if (!teamListed) return [STUDIO_HOST, LAPTOP_HOST];
  return teamHosts === "none" ? [] : [LAPTOP_HOST];
}

let harness: TeamPageHarness;
let activeWindowShell: WindowShell = "phone";

const SWEEP_ACCOUNT_ID = "user-me";

/**
 * Credits checks who is signed in before it reads their balance, and
 * `mountTeamPageOnPoolBuild` leaves that person out: the store is marked
 * signed in with no account id, and the auth service holds no session. With
 * nobody to check, Credits draws its failed read. This names the account and
 * answers authn's reads about it; no computer serves them.
 *
 * Only Credits gets the account. Named for every page, it starts reads on
 * Providers and Skills that this fixture does not answer.
 */
function signInForSection(section: SettingsSectionId): void {
  if (section !== "credits") return;
  const personal = userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 30,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [],
  );
  const user = {
    ...personal,
    user: { ...personal.user, id: SWEEP_ACCOUNT_ID },
  };
  useAuthStore.setState({
    contextMetadata: { userId: SWEEP_ACCOUNT_ID, username: SWEEP_ACCOUNT_ID },
  });
  harness.auth.revalidateCurrentContextAfterInvalidation = () =>
    Promise.resolve({ kind: "valid", user });
  harness.auth.fetchAuthenticatedUser = () => Promise.resolve(user);
  harness.auth.listCreditOffers = () =>
    Promise.resolve({ kind: "ok", offers: [] });
}

export function sweepHarness(): TeamPageHarness {
  return harness;
}

/**
 * Resolves once the sandbox catalogue "Start a sandbox" reads has answered.
 * Until then the button draws its loading spinner, whose frames are part of
 * the button's text. A catalogue no reader has enabled never loads, and is
 * not waited for.
 */
function catalogueAnswered(): Promise<void> {
  const cache = harness.queryClient.getQueryCache();
  const queryKey = sandboxQueryKeys.catalogue(
    harness.auth,
    useAuthStore.getState().contextMetadata?.userId ?? null,
    null,
  );
  const loading = (): boolean => {
    const query = cache.find({ queryKey, exact: true });
    if (query === undefined || query.isDisabled()) return false;
    const { data, status, fetchStatus } = query.state;
    return (
      data === undefined && (status !== "error" || fetchStatus === "fetching")
    );
  };
  if (!loading()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = cache.subscribe(() => {
      if (loading()) return;
      unsubscribe();
      resolve();
    });
  });
}

export async function settle(): Promise<void> {
  // Two quiet rounds: a read's answer can start the next read.
  for (let round = 0; round < 2; round += 1) {
    await act(async () => {
      await vi.waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
    });
  }
  // The rounds close by mounting what their answers drew, so the button can
  // start its catalogue read after the last quiet check.
  await act(() => catalogueAnswered());
}

const IN_PLACE_STATE = [
  '[data-testid="host-scope-unreachable"]',
  '[data-testid="host-scope-computer-needed"]',
].join(",");
const CANT_REACH = /Can't reach/;
export const RAW_REFUSAL =
  /This needs one of your computers|The server pool does not serve this method|Cannot call host RPC|E_COMPUTER_NEEDED/;
export const ERROR_LINE = /Couldn't/;

/** Each error line on screen, with a few words before it, for a failure to name. */
export function errorLines(text: string): string[] {
  return [...text.matchAll(/.{0,60}Couldn't[^.]{0,60}/g)].map((m) => m[0]);
}

/** Empties everything the recorders hold, so one section's reads never reach the next. */
export function resetRecords(): void {
  refusals.length = 0;
  reads.length = 0;
  streamBindings.length = 0;
}

/** The computer-only reads that ran with no host or the pool, inside a concealed body. */
export function concealedNullBoundReads(): string[] {
  return reads
    .filter((read) => {
      const route = hostRpcRouteOf(read.method);
      return (
        (route === "target-host" || route === "sender-host") &&
        (read.hostId === null || read.hostId === POOL_HOST_ID) &&
        read.ran &&
        read.concealed
      );
    })
    .map((read) => `${read.method}@${read.hostId ?? "none"}`);
}

/** The methods the page asked for and the host each client addressed. */
export function readSummary(): string[] {
  return [...new Set(reads.map((r) => `${r.method}@${r.hostId ?? "none"}`))];
}

/**
 * The null-bound reads each section is expected to run on the cloud, keyed by
 * method, target and the innermost component. Both sections draw the
 * computer-needed state in place of the data they cannot read.
 */
const EXPECTED_NULL_BOUND_READS: Readonly<
  Partial<Record<SettingsSectionId, readonly string[]>>
> = {
  "getting-started": [
    "read providers.list -> none via GettingStartedSettingsPanel",
  ],
  layout: ["read providers.list -> none via ReadLayoutUsage"],
};

const GATE_NOTICE_TEST_IDS = [
  "host-scope-empty",
  "host-scope-unreachable",
  "host-scope-vanished",
  "host-scope-lists-failed",
  "host-scope-computer-needed",
  "host-scope-update-needed",
];

function buttonNames(element: Element): string {
  return [...element.querySelectorAll("button")]
    .map((button) => button.textContent.trim())
    .join(" | ");
}

/** An element's words outside its buttons, one run per text-bearing leaf. */
function wordsOutsideButtons(element: Element): string {
  return [...element.querySelectorAll("*")]
    .filter(
      (child) =>
        child.children.length === 0 &&
        child.closest("button") === null &&
        child.textContent.trim() !== "",
    )
    .map((child) => child.textContent.trim())
    .join(" / ");
}

function shownOnScreen(element: Element): boolean {
  return element.closest('[style*="display: none"], [hidden]') === null;
}

const COMPUTER_ACTIONS = ["Connect a computer", "Start a sandbox"];

function gateNoticeLines(container: HTMLElement): string[] {
  return GATE_NOTICE_TEST_IDS.flatMap((testId) =>
    [...container.querySelectorAll(`[data-testid="${testId}"]`)]
      .filter(shownOnScreen)
      .map(
        (element) =>
          `${testId}: ${wordsOutsideButtons(element)} [${buttonNames(element)}]`,
      ),
  );
}

function needsHostLines(container: HTMLElement): string[] {
  return [...container.querySelectorAll('p[role="status"]')]
    .filter(
      (element) =>
        shownOnScreen(element) && NEEDS_HOST_LINE.test(element.textContent),
    )
    .map(
      (element) =>
        `needs-host-line: ${wordsOutsideButtons(element)} [${buttonNames(element)}]`,
    );
}

function nearestTestId(element: Element): string {
  return (
    element.closest("[data-testid]")?.getAttribute("data-testid") ??
    "(no testid)"
  );
}

function cantReachLines(container: HTMLElement): string[] {
  return [...container.querySelectorAll("*")]
    .filter(
      (leaf) =>
        leaf.children.length === 0 &&
        shownOnScreen(leaf) &&
        CANT_REACH.test(leaf.textContent) &&
        leaf.closest('[data-testid="host-scope-unreachable"]') === null,
    )
    .map(
      (leaf) =>
        `cant-reach in ${nearestTestId(leaf)}: ${leaf.textContent.trim()}`,
    );
}

function computerActionLines(container: HTMLElement): string[] {
  return [...container.querySelectorAll("button")]
    .filter(
      (button) =>
        shownOnScreen(button) &&
        COMPUTER_ACTIONS.includes(button.textContent.trim()),
    )
    .map(
      (button) =>
        `button "${button.textContent.trim()}" in ${nearestTestId(button)}`,
    );
}

/**
 * The scope notices on screen: the gate's own notices (empty, unreachable,
 * vanished and the rest), the line a team's content draws when no host runs
 * it, the Host page's own "can't reach" line, and every "Connect a computer"
 * or "Start a sandbox" button with the notice around it. One line each: the
 * surface, its exact words, its buttons.
 */
export function visibleSurfaces(container: HTMLElement): string[] {
  return [
    ...gateNoticeLines(container),
    ...needsHostLines(container),
    ...cantReachLines(container),
    ...computerActionLines(container),
  ];
}

const NEEDS_HOST_LINE =
  /a host running|can be reached|Couldn't read .* (computers|hosts)/;

/** The surfaces a scenario is expected to show, from `M3_SURFACES`. */
export function expectedSurfaces(section: string, scenario: string): string[] {
  return [...(M3_SURFACES[`${section} / ${scenario}`] ?? [])];
}

let expectedNullBoundReads: readonly string[] = [];

/** Sets the null-bound reads the section about to render is expected to run. */
export function expectNullBoundReads(section: SettingsSectionId): void {
  expectedNullBoundReads = EXPECTED_NULL_BOUND_READS[section] ?? [];
}

/** One report line per refused method, with the components that asked for it. */
export function refusalReport(): string[] {
  const observed = nullBoundReadReport();
  return [
    ...observed
      .filter((line) => !expectedNullBoundReads.includes(line))
      .map((line) => `unexpected ${line}`),
    ...expectedNullBoundReads
      .filter((line) => !observed.includes(line))
      .map((line) => `missing ${line}`),
    ...[...new Set(refusals.map((r) => `${r.kind} ${r.method} -> ${r.target}`))]
      .sort()
      .map((line) => {
        const [, method, , target] = line.split(" ");
        const chains = new Set(
          reads
            .filter(
              (read) =>
                read.method === method &&
                (target === "pool"
                  ? read.hostId === POOL_HOST_ID
                  : read.hostId === null),
            )
            .map((read) => read.chain.join(" < ")),
        );
        return `${line}  via ${[...chains].join(" | ") || "(no recorded read)"}`;
      }),
  ];
}

/**
 * One line per computer-only read (a `target-host` or `sender-host` method)
 * whose client addresses no host or the pool. Such a read is disabled by the
 * client's readiness and never reaches the routing table, so the refusal
 * report cannot see it. A stream bound to no host is listed the same way.
 */
export function nullBoundReadReport(): string[] {
  const lines = new Set<string>();
  for (const read of reads) {
    const route = hostRpcRouteOf(read.method);
    if (route !== "target-host" && route !== "sender-host") continue;
    if (read.hostId !== null && read.hostId !== POOL_HOST_ID) continue;
    if (!read.ran || read.concealed) continue;
    lines.add(
      `read ${read.method} -> ${read.hostId === null ? "none" : "pool"} via ${read.chain[0] ?? "(unknown)"}`,
    );
  }
  for (const binding of streamBindings) {
    if (binding.hostId !== null && binding.hostId !== POOL_HOST_ID) continue;
    if (binding.concealed) continue;
    lines.add(
      `stream binding -> ${binding.hostId === null ? "none" : "pool"} via ${binding.chain[0] ?? "(unknown)"}`,
    );
  }
  return [...lines].sort();
}

function applyWindowShell(shell: WindowShell): void {
  activeWindowShell = shell;
  if (shell === "phone") {
    setMobileApp(true);
    setPhoneLayoutOnly(true);
    installPhoneViewport(390);
    return;
  }
  setMobileApp(false);
  setPhoneLayoutOnly(false);
  installPhoneViewport(1280);
}

function sweepRunnerHost(shell: WindowShell): IRunnerHost {
  if (shell === "browser") {
    return { ...harness.runnerHost, hasLocalHost: false };
  }
  return harness.runnerHost;
}

/** Sections offered in `shell`, without leaking module-level mobile flags. */
export function sectionsForShell(
  shell: WindowShell,
): readonly SettingsSection[] {
  setMobileApp(shell === "phone");
  try {
    return visibleSettingsSections();
  } finally {
    setMobileApp(false);
  }
}

/** Registers the cloud-served window and the two computers around each case. */
export function registerSweepHarness(shell: WindowShell): void {
  // Loading Settings' module graph is the slow part of the first render (seven
  // seconds on a busy machine, against a test's twenty). It gets its own bound
  // here so no case's time includes it: a case that timed out inside the load
  // left its act open and every later render in the worker drew an empty body.
  beforeAll(async () => {
    settleProcessHostRpcTierPlan(poolEntry);
    await import("@/components/settings/settings-modal-content");
  }, 120_000);
  beforeEach(() => {
    // A read's answer reaches its readers inside the act round that sees the read finish.
    notifyManager.setScheduler((notify) => notify());
    applyWindowShell(shell);
    resetRecords();
    expectedNullBoundReads = [];
    teamListed = false;
    hostListAnswer = null;
    updateInstallAnswer = null;
    personalEnvironmentListed = true;
    harness = mountTeamPageOnPoolBuild(poolSource("owner"), {
      "environment.list": () => ({
        environments: [
          ...(teamListed
            ? [
                {
                  environmentId: TEAM_ENVIRONMENT_ID,
                  ownerKind: "organization" as const,
                  ownerId: "team-a",
                  roomId: "room-team",
                  label: "Acme",
                  effectiveRole: "owner" as const,
                  kind: "team" as const,
                  hostCount: 0,
                  providerHandle: "handle-a",
                },
              ]
            : []),
          ...(personalEnvironmentListed
            ? [
                {
                  environmentId: "env-personal",
                  ownerKind: "user" as const,
                  ownerId: "user-me",
                  roomId: "room-personal",
                  label: "Personal",
                  effectiveRole: "owner" as const,
                  kind: "personal" as const,
                  hostCount: 2,
                  providerHandle: null,
                },
              ]
            : []),
        ],
      }),
      "providers.list": () => ({ providers: [], native: null }),
      "providers.fallbackPolicy.get": () => ({
        policy: {
          enabled: false,
          ladder: ["profile", "tier", "wait", "notify"],
          graceWindowSeconds: 15,
          maxWaitMinutes: 360,
          returnToPreferred: "prompt",
          tierGroups: [
            {
              id: "fast",
              candidates: [
                {
                  harnessId: "claude",
                  modelFamily: "sonnet*",
                  reasoningEffort: null,
                },
              ],
            },
          ],
          defaultTierGroupId: "fast",
        },
        storedPolicyUnreadable: false,
        inFlightCount: 0,
        source: "own",
      }),
      "providers.fallbackPolicy.previewTierGroups": () => ({
        candidates: [],
      }),
      "agent.gui.listHarnesses": () => ({ harnesses: [] }),
      "host.status": () => ({
        ready: true,
        hostVersion: "1.5.0",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
        recordsHub: false,
      }),
      "host.identity.get": () => ({
        systemName: "Studio",
        customName: null,
        effectiveName: "Studio",
      }),
      "host.getInstallationInfo": () => ({ status: "unmanaged" as const }),
      "host.update.check": () => ({
        outcome: "ok" as const,
        effectiveIncludePreReleases: false,
        includePreReleasesSource: "stable-default" as const,
        manifest: {
          schemaVersion: 1 as const,
          generatedAt: "2026-08-12T00:00:00Z",
          latest: "1.5.0",
          versions: [],
        },
      }),
      "host.service.status": () => ({
        outcome: "ok" as const,
        state: "running" as const,
        label: "ai.traycer.host",
        manifestPath: "/tmp/ai.traycer.host.plist",
      }),
      "config.logLevels.get": () => ({
        cliLogLevel: "info" as const,
        hostLogLevel: "info" as const,
      }),
      "diagnostics.logs.list": () => ({ logs: [] }),
      "config.shell.get": () => ({
        path: "/bin/zsh",
        args: [],
        synthesised: false,
        entries: [],
      }),
      "config.env.list": () => ({ entries: [] }),
      "environment.configuration.guide.get": () => ({
        outcome: "unset",
        revision: "rev-1",
      }),
      "worktree.getAutoCleanupPolicy": () => ({
        enabled: true,
        inactivityDays: 14,
        scope: "proven",
        revision: 1,
        updatedAt: null,
        updatedByUserId: null,
        lastEvaluatedAt: null,
        nextEvaluationAt: null,
        pausedReason: null,
        bounds: { minDays: 1, maxDays: 90 },
      }),
      "worktree.listAutoCleanupRuns": () => ({
        runs: [],
        nextCursor: null,
      }),
      "environment.host.list": () => ({ hosts: listedHosts() }),
      "host.update.install": () => {
        if (updateInstallAnswer === null) {
          throw new HostRpcError({
            code: "RPC_ERROR",
            message:
              "No mock handler registered for method 'host.update.install'",
            requestId: "sweep-update-install",
            method: "host.update.install",
            fatalDetails: null,
          });
        }
        return updateInstallAnswer();
      },
    });
    harness.auth.listSandboxes = () =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [] } });
    // Nobody invited the signed-in person: the Environments page reads
    // invitations from authn, and an unserved read draws its teams-failed
    // notice, which is not what these windows are about.
    harness.auth.listEnvironmentInvitations = () =>
      Promise.resolve({ invitations: [] });
    recordStudioManifest();
    serveFromCloud();
  });
  afterEach(() => {
    notifyManager.setScheduler(defaultScheduler);
    cleanup();
    resetTeamPageHarness();
    resetNegotiatedManifests();
    useSelectionAuthorityStore.getState().reset();
    useSettingsHostScopeStore.getState().reset();
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: PERSONAL_PICK,
    });
    restorePhoneViewport();
    setMobileApp(false);
    setPhoneLayoutOnly(false);
  });
}

/**
 * Registers the sweep for the sections of `groups`. A scoped scenario (a
 * computer picked in the Host group or the Environment dropdown) applies to
 * the Environment and Host pages only.
 */
export function describeSweep(
  title: string,
  groups: readonly SettingsSectionGroupId[],
  only: readonly SettingsSectionId[] | null,
): void {
  const shell: WindowShell = "phone";
  const sections = sectionsForShell(shell).filter(
    (section) =>
      groups.includes(section.group) &&
      (only === null || only.includes(section.id)),
  );
  const groupOf = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s.group]));
  const scoped = groups.includes("personal");

  registerSweepHarness(shell);

  describe(`settings cloud sweep, ${title}: served by Traycer cloud, phone shell`, () => {
    for (const scenario of SCENARIOS) {
      if (scenario.kind !== "window" && !scoped) continue;
      for (const section of sections) {
        const group = groupOf.get(section.id);
        if (scenario.kind !== "window" && group !== "personal") continue;
        it(`${section.id} with ${scenario.name} sends no computer-only method to Traycer cloud`, async () => {
          applyScenario(scenario);
          expectNullBoundReads(section.id);
          signInForSection(section.id);
          const { SettingsPanelForSection } =
            await import("@/components/settings/settings-modal-content");
          const view = render(
            sweepTree(
              createElement(SettingsPanelForSection, { section: section.id }),
            ),
          );
          await settle();

          // (a) Traycer cloud serves no computer's own method.
          expect(refusalReport()).toEqual([]);
          // (b) No page draws a refusal or an error line in the window or on
          // an unreachable computer.
          const text = view.container.textContent;
          expect(text).not.toMatch(RAW_REFUSAL);
          expect(visibleSurfaces(view.container)).toEqual(
            expectedSurfaces(section.id, scenario.name),
          );
          if (scenario.kind === "window") {
            expect(errorLines(text), readSummary().join("\n")).toEqual([]);
          }
          // A Host page on an unreachable computer keeps its place and never
          // draws an error line. A Local pick keeps the gate notice, the
          // page's own "can't reach" line, or "Connect a computer". A
          // Personal pick with more than one computer keeps the Hosts list.
          if (scenario.kind !== "window" && !scenario.reachable) {
            if (section.id === "host") {
              expect(text).not.toMatch(ERROR_LINE);
              const inPlace =
                view.container.querySelector(IN_PLACE_STATE) !== null ||
                view.container.querySelector(
                  '[data-testid="hosts-list-pane"]',
                ) !== null ||
                CANT_REACH.test(text) ||
                screen.queryByRole("button", { name: "Connect a computer" }) !==
                  null;
              expect(inPlace).toBe(true);
            }
          }
        });
      }
    }
  });
}

export function selectComputerScope(
  kind: "host-group" | "environment-dropdown",
  hostId: string,
  hostName: string,
): void {
  applyScenario({
    name: kind,
    kind,
    hostId,
    hostName,
    reachable: hostId === STUDIO_ID,
  });
}

/** Sweeps every section `shell` shows under the cloud-served window. */
export function describeWindowSweep(title: string, shell: WindowShell): void {
  const sections = sectionsForShell(shell);
  registerSweepHarness(shell);

  describe(`settings cloud sweep, ${title}: served by Traycer cloud`, () => {
    for (const section of sections) {
      it(`${section.id} with the window sends no computer-only method to Traycer cloud`, async () => {
        const view = await renderSection(section.id);
        expect(refusalReport()).toEqual([]);
        const text = view.container.textContent;
        expect(text).not.toMatch(RAW_REFUSAL);
        expect(visibleSurfaces(view.container)).toEqual(
          expectedSurfaces(section.id, "the window"),
        );
        expect(errorLines(text), readSummary().join("\n")).toEqual([]);
      });
    }
  });
}

/** The active shell's providers around `children`, over the cloud-served window. */
export function sweepTree(children: ReactNode): ReactElement {
  return createElement(RunnerHostProvider, {
    runnerHost: sweepRunnerHost(activeWindowShell),
    children: createElement(PhoneTheme, {
      children: createElement(harness.Wrapper, {
        children: createElement(ConfigurationSourceContext.Provider, {
          value: { kind: "host" },
          children,
        }),
      }),
    }),
  });
}

/** Mounts one section the way the shell does, and waits for its reads to settle. */
export async function renderSection(
  section: SettingsSectionId,
): Promise<RenderResult> {
  expectNullBoundReads(section);
  signInForSection(section);
  const { SettingsPanelForSection } =
    await import("@/components/settings/settings-modal-content");
  const view = render(
    sweepTree(createElement(SettingsPanelForSection, { section })),
  );
  await settle();
  return view;
}
