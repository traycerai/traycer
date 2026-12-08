/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside the section it mounts. */
import "../../../../__tests__/test-browser-apis";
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
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ConnectionManifest } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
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
  STUDIO_ID,
} from "./settings-cloud-sweep-record";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { PhoneTheme } from "./phone-theme";
import { installPhoneViewport, restorePhoneViewport } from "./phone-viewport";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  SETTINGS_SECTIONS,
  visibleSettingsSections,
  type SettingsSectionGroupId,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/**
 * The Settings sweep: every page of a group, mounted under the phone shell
 * with the app served by Traycer cloud (the process plan has a pool, and the
 * pool is the effective host) and two computers on the account - Studio, which
 * the app can connect to, and Laptop, which is registered but not connectable.
 *
 * Client resolution is the real one: the window's binding, a real
 * `HostClient`, the real routing table. A page that names a computer is sent
 * to that computer; a page that reads through the window is sent to the pool,
 * and a computer's own method sent there is refused (`E_COMPUTER_NEEDED`).
 * Only the account's host lists are served by a fixture.
 */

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

/** Studio's handshake: every method the registry names, at its current version. */
function recordStudioManifest(): void {
  const manifest: ConnectionManifest = Object.fromEntries(
    Object.keys(hostRpcRegistry).map((method) => [
      method,
      { major: 1, minor: 0 },
    ]),
  );
  recordNegotiatedHostManifest(STUDIO_ID, manifest);
}

let harness: TeamPageHarness;

export function sweepHarness(): TeamPageHarness {
  return harness;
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
}

const IN_PLACE_STATE = [
  '[data-testid="host-scope-unreachable"]',
  '[data-testid="host-scope-computer-needed"]',
].join(",");
const CANT_REACH = /Can't reach/;
export const RAW_REFUSAL =
  /This needs one of your computers|The server pool does not serve this method|E_COMPUTER_NEEDED/;
const ERROR_LINE = /Couldn't/;

/** One report line per refused method, with the components that asked for it. */
export function refusalReport(): string[] {
  return [...new Set(refusals.map((r) => `${r.method} -> ${r.targetHostId}`))]
    .sort()
    .map((line) => {
      const method = line.split(" -> ")[0];
      const chains = new Set(
        reads
          .filter(
            (read) => read.method === method && read.hostId === POOL_HOST_ID,
          )
          .map((read) => read.chain.join(" < ")),
      );
      return `${line}  via ${[...chains].join(" | ") || "(no recorded read)"}`;
    });
}

/** Registers the cloud-served window and the two computers around each case. */
export function registerSweepHarness(): void {
  beforeAll(() => {
    settleProcessHostRpcTierPlan(poolEntry);
  });
  beforeEach(() => {
    setMobileApp(true);
    setPhoneLayoutOnly(true);
    installPhoneViewport(390);
    refusals.length = 0;
    reads.length = 0;
    harness = mountTeamPageOnPoolBuild(poolSource("owner"), {
      "environment.list": () => ({
        environments: [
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
        ],
      }),
      "environment.host.list": () => ({
        hosts: [
          { ...reachableHost, hostId: STUDIO_ID, hostLabel: "Studio" },
          {
            ...reachableHost,
            hostId: LAPTOP_ID,
            hostLabel: "Laptop",
            reachable: false,
          },
        ],
      }),
    });
    recordStudioManifest();
    serveFromCloud();
  });
  afterEach(() => {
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
  const sections = visibleSettingsSections().filter(
    (section) =>
      groups.includes(section.group) &&
      (only === null || only.includes(section.id)),
  );
  const groupOf = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s.group]));
  const scoped = groups.includes("personal") || groups.includes("host");

  registerSweepHarness();

  describe(`settings cloud sweep, ${title}: served by Traycer cloud, phone shell`, () => {
    for (const scenario of SCENARIOS) {
      if (scenario.kind !== "window" && !scoped) continue;
      for (const section of sections) {
        const group = groupOf.get(section.id);
        if (
          scenario.kind !== "window" &&
          group !== "personal" &&
          group !== "host"
        )
          continue;
        it(`${section.id} with ${scenario.name} sends no computer-only method to Traycer cloud`, async () => {
          applyScenario(scenario);
          const { SettingsPanelForSection } =
            await import("@/components/settings/settings-modal-content");
          const view = render(
            <RunnerHostProvider runnerHost={harness.runnerHost}>
              <PhoneTheme>
                <harness.Wrapper>
                  <SettingsPanelForSection section={section.id} />
                </harness.Wrapper>
              </PhoneTheme>
            </RunnerHostProvider>,
          );
          await settle();

          // (a) Traycer cloud serves no computer's own method.
          expect(refusalReport()).toEqual([]);
          // (b) A computer's own section (the Host group) held on an
          // unreachable computer keeps its place - the gate's notice, the
          // page's own "can't reach" line or "Connect a computer" - and never
          // draws an error line or a raw refusal.
          if (scenario.kind !== "window" && !scenario.reachable) {
            const text = view.container.textContent;
            expect(text).not.toMatch(RAW_REFUSAL);
            if (group === "host") {
              expect(text).not.toMatch(ERROR_LINE);
              const inPlace =
                view.container.querySelector(IN_PLACE_STATE) !== null ||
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

/** The phone shell's providers around `children`, over the cloud-served window. */
export function sweepTree(children: ReactNode): ReactElement {
  return createElement(RunnerHostProvider, {
    runnerHost: harness.runnerHost,
    children: createElement(PhoneTheme, {
      children: createElement(harness.Wrapper, { children }),
    }),
  });
}

/** Mounts one section the way the phone shell does, and waits for its reads to settle. */
export async function renderSection(
  section: SettingsSectionId,
): Promise<RenderResult> {
  const { SettingsPanelForSection } =
    await import("@/components/settings/settings-modal-content");
  const view = render(
    sweepTree(createElement(SettingsPanelForSection, { section })),
  );
  await settle();
  return view;
}
