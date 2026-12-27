// Overview ▸ Updates tab: the single-row auto-update group, its work
// while the host cannot be reached, the denied/unknown list
// fallbacks, a refused install's two surfaces, and Check now (on the version
// list's heading) sharing the answer card's own check.
//
// Same mocking boundary as the sibling Overview suites: `useHostScope` and
// `@/lib/host`'s `useHostBinding` are mocked rather than standing up a host
// runtime (see `host-overview-updates.test.tsx`, which this file deliberately
// does not duplicate — every case here is new coverage).
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => hostScopeFixture(scopeOverrides.current),
    useHostScopeFor: () => hostScopeFixture(scopeOverrides.current),
  };
});

const policyRoute = vi.hoisted(() => ({
  current: "registry" as "registry" | "sandbox" | "denied" | "unknown",
}));
vi.mock("@/hooks/auth/use-host-policy-write-route", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/auth/use-host-policy-write-route")
    >();
  return {
    ...actual,
    useHostPolicyWriteRoute: () =>
      policyRoute.current === "sandbox"
        ? { kind: "sandbox" as const, sandboxId: "sandbox-row" }
        : { kind: policyRoute.current },
  };
});

interface HostBindingMock {
  readonly hostClient: unknown;
  readonly directory: {
    readonly list: () => Promise<readonly []>;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
    readonly getLocalEntry: () => null;
    readonly getLocalHostId: () => string | null;
    readonly findById: (hostId: string) => HostDirectoryEntry | null;
  };
}
const hostBindingMock = vi.hoisted((): { current: HostBindingMock | null } => ({
  current: null,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

// The account-write half of the auto-update row: mocked directly, the same
// boundary `host-registry-updates.test.tsx` uses, so a test can assert the
// exact write without standing up `useAuthStore`/`AuthService`.
const { mutateSpy } = vi.hoisted(() => ({ mutateSpy: vi.fn() }));
vi.mock("@/hooks/auth/use-update-host-version-mutation", () => ({
  useUpdateHostVersionPolicy: () => ({
    mutate: mutateSpy,
    isPending: false,
    error: null,
  }),
}));

import type { ReactElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostAvailableManifest } from "@traycer/protocol/host/maintenance/index";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods as recordNegotiatedHostMethodsByName,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ManifestMethodEntry } from "@traycer/protocol/framework/index";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  DesktopAppUpdateChannelChange,
  DesktopAppUpdateCheckIntent,
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
  DesktopCompatRecoveryPlan,
} from "@/lib/windows/types";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { HOST_HEALTH_TONE } from "@/components/settings/host-scope/host-health";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { resetHostServiceWriteLatchesForTest } from "@/components/settings/panels/host-service-write-latch-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  buildOverviewHostFixture,
  hostInstallRecord,
  hostStagedRecord,
  hostUpdateAttempt,
  managedHostInstallation,
  parkedHostStatus,
  selectHostOverviewTab,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

beforeEach(() => {
  resetHostServiceWriteLatchesForTest();
});

afterEach(() => {
  cleanup();
  resetHostServiceWriteLatchesForTest();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  policyRoute.current = "registry";
  hostBindingMock.current = null;
  mutateSpy.mockClear();
});

const ALL_OVERVIEW_METHODS = [
  "host.status",
  "host.identity.get",
  "host.identity.set",
  "host.getInstallationInfo",
  "host.restart",
  "host.doctor",
  "host.update.check",
  "host.update.install",
  "diagnostics.logs.tail",
] as const;

/** Only the two methods any suite in this file varies carry a negotiated minor. */
function negotiatedMinorFor(
  method: string,
  installMinor: number,
  statusMinor: number,
): number {
  if (method === "host.update.install") return installMinor;
  if (method === "host.status") return statusMinor;
  return 0;
}

function recordOverviewHostMethods(
  hostId: string,
  methods: readonly string[],
  installMinor: number,
  statusMinor: number,
): void {
  recordNegotiatedHostMethodsByName(hostId, methods);
  const manifest: Record<string, ManifestMethodEntry> = {};
  for (const method of methods) {
    manifest[method] = {
      major: 1,
      minor: negotiatedMinorFor(method, installMinor, statusMinor),
    };
  }
  recordNegotiatedHostManifest(hostId, manifest);
}

/** Plain method negotiation, no explicit minor — every case that doesn't need
 * `host.update.install`'s @1.3 refusal fields (`reason`/`storeFloor`). */
function recordNegotiatedHostMethods(
  hostId: string,
  methods: readonly string[],
): void {
  recordNegotiatedHostMethodsByName(hostId, methods);
}

function bindingWith(hostClient: unknown): HostBindingMock {
  return {
    hostClient,
    directory: {
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
      getLocalEntry: () => null,
      getLocalHostId: () => null,
      findById: () => null,
    },
  };
}

function makeRunnerHost(): IRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function registryItemFor(
  hostId: string,
  updatePolicy: "auto" | "manual",
): HostListItem {
  return {
    hostId,
    displayName: hostId,
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy,
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
  };
}

function sandboxItemFor(
  hostId: string,
  updatePolicy: "auto" | "manual",
  updateState: "current" | "pending",
): HostListItem {
  const item = registryItemFor(hostId, updatePolicy);
  return {
    ...item,
    kind: "sandbox",
    status: { ...item.status, updateState },
  };
}

/** A `host.update.check` manifest with the given versions, `darwin-arm64` the
 * only platform key — the shape a current CLI's projected answer takes. */
function multiVersionManifest(
  versions: readonly string[],
): HostAvailableManifest {
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-12T00:00:00Z",
    latest: versions[0],
    versions: versions.map((version) => ({
      version,
      releasedAt: "2026-08-12T00:00:00Z",
      releaseNotesUrl: "https://example.invalid/notes",
      yanked: false,
      deprecationReason: null,
      requiredCliVersion: null,
      platforms: {
        "darwin-arm64": {
          available: true,
          unavailableReason: null,
          url: "https://example.invalid/host.tar.gz",
          sizeBytes: 1024,
          sha256: "a".repeat(64),
          signatureUrl: "https://example.invalid/host.tar.gz.minisig",
          signatureAlgorithm: "minisign" as const,
          publicKeyId: "key-1",
        },
      },
    })),
  };
}

/** A successful `host.update.check` answer listing the given versions. */
function okAnswer(
  versions: readonly string[],
  includePreReleases: boolean,
): ResponseOfMethod<HostRpcRegistry, "host.update.check"> {
  return {
    outcome: "ok" as const,
    effectiveIncludePreReleases: includePreReleases,
    includePreReleasesSource: includePreReleases
      ? ("explicit-include" as const)
      : ("stable-default" as const),
    manifest: multiVersionManifest(versions),
  };
}

/** A promise a test holds open, and the one call that lets it go. */
interface Gate {
  readonly promise: Promise<void>;
  readonly release: () => void;
}

function makeGate(): Gate {
  let release: () => void = () => {
    throw new Error("gate was not initialized");
  };
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

function panelElement(
  client: QueryClient,
  runnerHost: IRunnerHost,
): ReactElement {
  return (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

/**
 * Renders the panel and returns a `rerender` that replays the SAME element —
 * so a test can mutate `scopeOverrides.current` (a scope flip, e.g. reachable
 * → unreachable) and force the mocked `useHostScope` to be called again, the
 * same pattern `host-overview-operation-card.test.tsx`'s
 * `renderPanelPersistent` uses.
 */
function renderPanelPersistent(): { readonly rerender: () => void } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = makeRunnerHost();
  const { rerender } = render(panelElement(client, runnerHost));
  return { rerender: () => rerender(panelElement(client, runnerHost)) };
}

function scopeFrom(
  hostId: string,
  fixture: OverviewHostFixture,
  item: HostListItem,
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    host: hostScopeOptionFixture({
      hostId,
      isLocalMachine: false,
      connectable: true,
      item,
    }),
    hostId,
    status: "ready",
    client: fixture.client,
    ...overrides,
  };
}

describe("<HostSettingsPanel /> Overview ▸ Updates tab", () => {
  it("gates every team-sandbox version write on the sandbox-list verdict", async () => {
    const hostId = "team-sandbox-host";
    const item = sandboxItemFor(hostId, "auto", "current");
    const fixture = buildOverviewHostFixture({
      hostId,
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve(okAnswer(["1.6.0", "1.5.0"], false)),
      },
    });
    recordNegotiatedHostMethods(hostId, ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = {
      ...scopeFrom(hostId, fixture, item, {}),
      host: hostScopeOptionFixture({
        hostId,
        isLocalMachine: false,
        item,
        kind: "sandbox",
        version: "1.5.0",
        sandbox: {
          state: "awake",
          registryState: "awake",
          frozen: false,
          summary: null,
          teamOwned: true,
          ownerKind: "team",
        },
      }),
    };
    policyRoute.current = "sandbox";
    const panel = renderPanelPersistent();

    await selectHostOverviewTab("updates");
    await screen.findByTestId("host-overview-answer-card");
    await screen.findByTestId("host-version-rows");

    const installLatest = within(
      screen.getByTestId("host-version-rows"),
    ).getByRole("button", { name: "Install 1.6.0" });
    const checkNow = screen.getByTestId("host-overview-update-check");
    const includePreReleases = screen.getByRole("checkbox", {
      name: "Include release candidates",
    });

    for (const verdict of [
      { kind: "sandbox", writable: true },
      { kind: "denied", writable: false },
      { kind: "unknown", writable: false },
    ] as const) {
      policyRoute.current = verdict.kind;
      panel.rerender();

      await waitFor(() => {
        expect(
          screen
            .getByTestId(`host-auto-update-${hostId}`)
            .hasAttribute("disabled"),
        ).toBe(!verdict.writable);
        expect(
          screen
            .getByTestId("host-overview-update-now")
            .hasAttribute("disabled"),
        ).toBe(!verdict.writable);
        expect(installLatest.hasAttribute("disabled")).toBe(!verdict.writable);
      });
      expect(checkNow.hasAttribute("disabled")).toBe(false);
      expect(includePreReleases.hasAttribute("disabled")).toBe(false);
    }

    const computerItem = registryItemFor(hostId, "auto");
    policyRoute.current = "registry";
    scopeOverrides.current = {
      ...scopeFrom(hostId, fixture, computerItem, {}),
      host: hostScopeOptionFixture({
        hostId,
        isLocalMachine: false,
        item: computerItem,
        kind: "personal",
        version: "1.5.0",
      }),
    };
    panel.rerender();
    await waitFor(() => {
      expect(
        screen
          .getByTestId(`host-auto-update-${hostId}`)
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(
        screen.getByTestId("host-overview-update-now").hasAttribute("disabled"),
      ).toBe(false);
      expect(
        within(screen.getByTestId("host-version-rows"))
          .getByRole("button", {
            name: "Install 1.6.0",
          })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
  });

  it("keeps the no-route team sandbox controls on their separate live and policy verdicts", async () => {
    const hostId = "offline-team-sandbox-host";
    const item = sandboxItemFor(hostId, "auto", "pending");
    const entry = sandboxHostEntry(hostId, { id: "team-a", name: "Alpha" });
    const oldEntry = {
      ...entry,
      remoteStatus: { ...entry.remoteStatus, appVersion: "0.0.1" },
    };
    const fixture = buildOverviewHostFixture({
      hostId,
      isLocalMachine: false,
      hostVersion: "1.5.0",
      busy: true,
      busySessionCount: 2,
    });
    recordNegotiatedHostMethods(hostId, ALL_OVERVIEW_METHODS);
    const binding = bindingWith(fixture.client);
    hostBindingMock.current = {
      ...binding,
      directory: {
        ...binding.directory,
        findById: (candidateHostId) =>
          candidateHostId === hostId ? oldEntry : null,
      },
    };
    scopeOverrides.current = {
      ...scopeFrom(hostId, fixture, item, { status: "unreachable" }),
      host: hostScopeOptionFixture({
        hostId,
        isLocalMachine: false,
        connectable: false,
        health: {
          state: "offline",
          label: "Offline",
          detail: "Last seen 1 minute ago",
          tone: HOST_HEALTH_TONE.offline,
        },
        item,
        entry: oldEntry,
        kind: "sandbox",
        version: "0.0.1",
        sandbox: {
          state: "awake",
          registryState: "awake",
          frozen: false,
          summary: null,
          teamOwned: true,
          ownerKind: "team",
        },
      }),
    };
    policyRoute.current = "sandbox";
    const panel = renderPanelPersistent();

    await screen.findByTestId("host-scope-update-host");
    await selectHostOverviewTab("updates");
    expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(screen.queryByTestId(`host-update-drain-gate-${hostId}`)).toBeNull();

    for (const verdict of [
      { kind: "sandbox", writable: true },
      { kind: "denied", writable: false },
      { kind: "unknown", writable: false },
    ] as const) {
      policyRoute.current = verdict.kind;
      panel.rerender();
      await waitFor(() => {
        expect(
          screen
            .getByTestId(`host-auto-update-${hostId}`)
            .hasAttribute("disabled"),
        ).toBe(!verdict.writable);
        expect(
          screen.getByTestId("host-scope-update-host").hasAttribute("disabled"),
        ).toBe(!verdict.writable);
      });
      expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
      expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
      expect(
        screen.queryByTestId(`host-update-drain-gate-${hostId}`),
      ).toBeNull();
    }
  });

  it("shows the specific-version and release-candidate guidance beside the version controls", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      {},
    );
    renderPanelPersistent();

    await selectHostOverviewTab("updates");

    expect(
      screen.getByText(
        "Install a specific host version — upgrade to a release candidate or hotfix, or downgrade to an earlier release.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Show RC host versions when choosing a version."),
    ).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "Include release candidates" }),
    ).toBeTruthy();
  });

  it("draws no group label over the single-row auto-update group, and its switch still writes the account policy while the host can't be reached", async () => {
    // The contrast: "Pick a different version" gets an explicit
    // label div ahead of its bordered group; the auto-update row does not —
    // its own title stands for the group. A regression that wrapped the row
    // in a labelled group (the way every OTHER group on this tab is) would
    // render a `<div>` whose text is "Auto-update"; today only the row's own
    // `<p>` carries that text.
    //
    // The write is an account record (`host.update.check`/`install` never
    // enter into it), which is exactly why it must keep working on a host
    // this page cannot reach — a registry row a person can still see and
    // toggle from Updates even while the host itself is offline.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      { status: "unreachable" },
    );
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );

    await selectHostOverviewTab("updates");

    // No standalone label div for the auto-update group — only its own row
    // title, which renders in a `<p>`.
    expect(screen.queryByText("Auto-update", { selector: "div" })).toBeNull();
    expect(screen.getByText("Auto-update", { selector: "p" })).toBeTruthy();

    const toggle = await screen.findByTestId("host-auto-update-host-a");
    expect(toggle.hasAttribute("disabled")).toBe(false);
    fireEvent.click(toggle);

    expect(mutateSpy).toHaveBeenCalledWith({
      updatePolicy: "auto",
      desiredVersion: undefined,
      force: undefined,
    });
  });

  it("replaces the version list with the unreachable sentence while the auto-update row stays", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      {},
    );
    const panel = renderPanelPersistent();

    await selectHostOverviewTab("updates");
    await screen.findByTestId("host-overview-version-picker");

    // The scope stops being usable — the host goes unreachable — with
    // nothing else about the fixture changing, the same shape a negotiated
    // peer dropping connection leaves it in.
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      { status: "unreachable" },
    );
    panel.rerender();

    await waitFor(() => {
      expect(
        screen.getByText("Connect to host-a to choose a version."),
      ).toBeTruthy();
    });
    expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
    // The account-backed row survives the very state that removed the list.
    expect(screen.getByTestId("host-auto-update-host-a")).toBeTruthy();
  });

  it("a transient refused install shows once, in the strip above the tabs", async () => {
    const installed: string[] = [];
    let releaseInstall: () => void = () => {
      throw new Error("install gate was not initialized");
    };
    const gate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.7.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.7.0", "1.6.0", "1.6.1"]),
          }),
        "host.update.install": async (req) => {
          installed.push(req.version);
          await gate;
          return {
            outcome: "cli-failed" as const,
            reason: `host-a's CLI can't downgrade to v${req.version}`,
            storeFloor: null,
          };
        },
      },
    });
    // @1.3 install negotiated so the mock's `reason`/`storeFloor` fields
    // actually decode — the store-floor suite's own precedent.
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      {},
    );
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );

    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    const targetRow = rows.find((row) => row.textContent.includes("v1.6.0"));
    // Keep the peer installable by the running host's format-5 reader.
    const otherRow = rows.find((row) => row.textContent.includes("v1.6.1"));
    if (targetRow === undefined || otherRow === undefined) {
      throw new Error("expected both version rows to render");
    }

    fireEvent.click(
      within(targetRow).getByRole("button", { name: "Install 1.6.0" }),
    );

    // While the dispatch is in flight every row freezes — the one pressed
    // and its peers alike.
    await waitFor(() => {
      expect(
        within(otherRow)
          .getByRole("button", { name: "Install 1.6.1" })
          .hasAttribute("disabled"),
      ).toBe(true);
    });

    releaseInstall();
    await gate;

    // The refusal reads once, in the strip above the tabs. This host is
    // current (1.7.0 is the latest), so the answer stays quiet.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-update-failure").textContent,
      ).toContain("host-a's CLI can't downgrade to v1.6.0");
    });
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(
      screen.queryByTestId("host-overview-version-install-refused"),
    ).toBeNull();

    // The rows unfreeze; nothing switched tabs.
    await waitFor(() => {
      expect(
        within(otherRow)
          .getByRole("button", { name: "Install 1.6.1" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      screen
        .getByTestId("host-overview-tab-panel-updates")
        .getAttribute("data-state"),
    ).toBe("active");

    // Try again is about 1.6.0, though there is nothing newer to update to.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(installed).toEqual(["1.6.0", "1.6.0"]));
  });

  it("a refused install under an available answer shows in the strip with Try again, on every tab", async () => {
    let installCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve(okAnswer(["1.6.0", "1.5.0"], false)),
        "host.update.install": () => {
          installCalls += 1;
          return Promise.resolve({
            outcome: "cli-failed" as const,
            reason: "host-a's CLI can't install v1.6.0",
            storeFloor: null,
          });
        },
      },
    });
    // @1.3 install negotiated so the mock's `reason`/`storeFloor` fields
    // actually decode, as in the refused-install test above.
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      {},
    );
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );

    await selectHostOverviewTab("updates");
    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("available");
    const updateActions = await screen.findAllByTestId(
      "host-overview-update-now",
    );
    expect(updateActions).toHaveLength(1);
    expect(within(card).queryByTestId("host-overview-update-now")).toBeNull();
    fireEvent.click(updateActions[0]);

    // The refusal lands in the strip; the answer keeps its `available` kind
    // and says nothing of it.
    const failure = await screen.findByTestId("host-overview-update-failure");
    expect(failure.textContent).toContain("host-a's CLI can't install v1.6.0");
    expect(
      within(screen.getByTestId("host-overview-notices")).getByTestId(
        "host-overview-update-failure",
      ),
    ).toBe(failure);
    expect(card.textContent).not.toContain("can't install");
    expect(screen.getAllByTestId("host-overview-answer-card")).toHaveLength(1);
    expect(
      screen
        .getByTestId("host-overview-answer-card")
        .getAttribute("data-answer"),
    ).toBe("available");

    await selectHostOverviewTab("ports");
    expect(screen.getByTestId("host-overview-update-failure")).toBe(failure);
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(installCalls).toBe(2));
  });

  it("a failed check after a failed install says its own reason in the card, and the install's failure stays in the strip", async () => {
    // Two failures, two places: under "Update check failed" an earlier
    // install's error would read as what the check said.
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.resolve(okAnswer(["1.6.0", "1.5.0"], false));
          }
          return Promise.resolve({ outcome: "invalid-output" as const });
        },
        // `reason: null` and no store floor: a bad ATTEMPT, which sets the
        // page's `installFailure` (a reason would be a retained refusal,
        // which Check now clears).
        "host.update.install": () =>
          Promise.resolve({
            outcome: "cli-failed" as const,
            reason: null,
            storeFloor: null,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      {},
    );
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );

    await selectHostOverviewTab("updates");
    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("available");
    fireEvent.click(await screen.findByTestId("host-overview-update-now"));
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-update-failure").textContent,
      ).toContain("host-a's Traycer CLI couldn't complete the request.");
    });

    // Now the check itself fails, with no catalog, and with a failure text
    // of its own (`invalid-output`) that differs from the install's.
    await waitFor(() => {
      expect(
        screen
          .getByTestId("host-overview-update-check")
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    fireEvent.click(screen.getByTestId("host-overview-update-check"));
    await waitFor(() => expect(checkCalls).toBe(2));
    await waitFor(() => {
      expect(
        screen
          .getByTestId("host-overview-answer-card")
          .getAttribute("data-answer"),
      ).toBe("check-failed");
    });

    const failedCard = screen.getByTestId("host-overview-answer-card");
    const line = screen.getByTestId("host-overview-updates");
    expect(line.textContent).toBe("Couldn't check for updates on host-a.");
    expect(line.textContent).not.toContain("couldn't complete");
    expect(
      within(failedCard).getByTestId("host-overview-update-check-failed")
        .textContent,
    ).toContain("answered in a format this app doesn't understand");
    expect(
      screen.getByTestId("host-overview-update-failure").textContent,
    ).toContain("host-a's Traycer CLI couldn't complete the request.");
  });

  it("Check now, with no list to show, runs the exact check the answer card uses, refreshing both from one request", async () => {
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.resolve({ outcome: "invalid-output" as const });
          }
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      {},
    );
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );

    await selectHostOverviewTab("updates");
    await waitFor(() => expect(checkCalls).toBe(1));
    await screen.findByText(
      "This host didn't return a list of installable versions.",
    );

    // The page's ONE Check now sits on the version list's heading, even with
    // the list empty; the empty list carries no second copy of it.
    const check = within(
      screen.getByTestId("host-overview-version-picker"),
    ).getByTestId("host-overview-update-check");
    fireEvent.click(check);

    // ONE new request — if Check now fired its own separate ask instead of
    // the page's shared one, this would either stay at 1 (a dead button) or
    // jump straight past 2 as two instances raced.
    await waitFor(() => expect(checkCalls).toBe(2));

    // Both surfaces read the SAME answer from that one request: the list now
    // has a row, and the answer card's own sentence — leading this same
    // Updates tab — names the same version.
    await waitFor(() => {
      const rows = within(screen.getByTestId("host-version-rows"));
      expect(rows.getByText("v1.6.0")).toBeTruthy();
    });
    expect(screen.getByTestId("host-overview-updates").textContent).toContain(
      "v1.6.0 is available.",
    );
  });

  it("a structurally not-manageable host replaces the version list with its reason but keeps the auto-update row", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({ outcome: "cli-unavailable" as const }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      {},
    );
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );

    await selectHostOverviewTab("updates");

    // Scoped to the Updates pane, and exactly ONE copy. The answer card
    // leads this tab and states the reason itself (its degrade body); the
    // version list used to add the same sentence as its own fallback directly
    // under it, which read as the same notice twice.
    const updatesPane = within(
      screen.getByTestId("host-overview-tab-panel-updates"),
    );
    await waitFor(() => {
      expect(
        updatesPane.getAllByText(
          "host-a has no Traycer CLI installed to run this, so it can't be done over the connection.",
        ),
      ).toHaveLength(1);
    });
    expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
    // The reason replaces the LIST; the account-backed auto-update row is
    // untouched by a refusal the host's CLI made, not the account.
    expect(screen.getByTestId("host-auto-update-host-a")).toBeTruthy();
  });

  // `versionConnecting` (`host-overview-panel.tsx`) never read
  // `host.health.state === "restarting"`, so an expected restart fell through
  // to whatever the scope status or operation view said instead of the
  // loading shape every other region already gives a restart. Two arms, one
  // per case.
  it("health restarting, scope unreachable with a null client: the connecting shape replaces the unreachable sentence, and the auto-update row stays", async () => {
    hostBindingMock.current = null;
    scopeOverrides.current = {
      host: hostScopeOptionFixture({
        hostId: "host-a",
        isLocalMachine: false,
        connectable: false,
        item: registryItemFor("host-a", "manual"),
        health: {
          state: "restarting",
          label: "Restarting…",
          detail: null,
          tone: "idle",
        },
      }),
      hostId: "host-a",
      status: "unreachable",
      client: null,
    };
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );

    await selectHostOverviewTab("updates");

    const updatesPane = within(
      screen.getByTestId("host-overview-tab-panel-updates"),
    );
    await updatesPane.findByTestId("host-scope-connecting");
    // The unreachable fallback ("replaces the version list with the
    // unreachable sentence…" above) must NOT win here — an expected restart
    // is a wait, not the outage that sentence describes.
    expect(
      updatesPane.queryByText("Connect to host-a to choose a version."),
    ).toBeNull();
    // The account write keeps working through the wait, same as it does
    // through a genuine outage.
    expect(updatesPane.getByTestId("host-auto-update-host-a")).toBeTruthy();
  });

  it("health restarting, scope usable, no operation observation: the connecting shape replaces the picker", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = {
      host: hostScopeOptionFixture({
        hostId: "host-a",
        isLocalMachine: false,
        connectable: true,
        item: registryItemFor("host-a", "manual"),
        health: {
          state: "restarting",
          label: "Restarting…",
          detail: null,
          tone: "idle",
        },
      }),
      hostId: "host-a",
      status: "ready",
      // `host.status`'s default fixture answer carries no `updateOperation`
      // (`updateOperation: null`) — the health flipped before the host's own
      // report of the restart did, which is exactly the gap the fix closes.
      client: fixture.client,
    };
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );

    await selectHostOverviewTab("updates");

    const updatesPane = within(
      screen.getByTestId("host-overview-tab-panel-updates"),
    );
    await updatesPane.findByTestId("host-scope-connecting");
    expect(
      updatesPane.queryByTestId("host-overview-version-picker"),
    ).toBeNull();
  });
});

// A RE-CHECK IS NOT AN ANSWER (`describeCheckState`): the answer card must not
// unmount for the span of a re-check. Each case below holds the second
// `host.update.check` open and asserts, in that window, that the SAME card
// node is still on screen; on the old behaviour the in-flight fetch answered
// "checking", which draws no card, so `getByTestId` throws and `toBe` fails.
describe("<HostSettingsPanel /> Overview ▸ Updates tab — a re-check leaves the answer standing", () => {
  async function openUpdatesTab(fixture: OverviewHostFixture): Promise<void> {
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixture,
      registryItemFor("host-a", "manual"),
      {},
    );
    render(
      panelElement(
        new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        }),
        makeRunnerHost(),
      ),
    );
    await selectHostOverviewTab("updates");
  }

  function checkNow(): HTMLElement {
    return screen.getByTestId("host-overview-update-check");
  }

  it("the standing live region is mounted and empty while the first check is held, and the available card arrives inside the SAME node", async () => {
    // Pins: the polite region exists, empty, before its content does - one
    // inserted already filled is not announced.
    const gate = makeGate();
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () =>
          gate.promise.then(() => okAnswer(["1.6.0"], false)),
      },
    });
    await openUpdatesTab(fixture);

    const live = await screen.findByTestId("host-overview-answer-live");
    // Check now spinning is the sign the first check is in flight, held.
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(true);
    });
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.classList.contains("sr-only")).toBe(true);
    expect(live.childNodes).toHaveLength(0);
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();

    gate.release();
    const card = await within(live).findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("available");
    expect(screen.getByTestId("host-overview-answer-live")).toBe(live);
    expect(live.classList.contains("sr-only")).toBe(false);
  });

  it("Check now over an available answer keeps the card mounted (same node) with Update now disabled, and Update now returns when it settles", async () => {
    // Pins: the card must not unmount for the span of a re-check.
    const gate = makeGate();
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.resolve(okAnswer(["1.6.0"], false));
          }
          return gate.promise.then(() => okAnswer(["1.6.0"], false));
        },
      },
    });
    await openUpdatesTab(fixture);

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("available");
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(false);
    });
    expect(
      screen.getByTestId("host-overview-update-now").hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.click(checkNow());
    await waitFor(() => expect(checkCalls).toBe(2));
    // The render of the in-flight re-check is on screen once Check now spins.
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(true);
    });

    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("available");
    expect(
      screen.getByTestId("host-overview-update-now").hasAttribute("disabled"),
    ).toBe(true);

    gate.release();
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(false);
    });
    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("available");
    expect(
      screen.getByTestId("host-overview-update-now").hasAttribute("disabled"),
    ).toBe(false);
  });

  it("ticking Include release candidates keeps the card mounted (same node) while the new check is held", async () => {
    // Pins: the card must not unmount while a query-key change re-asks the
    // host with the previous catalog kept on screen (`keepPreviousData`).
    const gate = makeGate();
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.resolve(okAnswer(["1.6.0"], false));
          }
          return gate.promise.then(() => okAnswer(["1.6.0"], true));
        },
      },
    });
    await openUpdatesTab(fixture);

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("available");
    const checkbox = screen.getByRole("checkbox", {
      name: "Include release candidates",
    });
    await waitFor(() => {
      expect(checkbox.hasAttribute("disabled")).toBe(false);
    });

    fireEvent.click(checkbox);
    await waitFor(() => expect(checkCalls).toBe(2));
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(true);
    });

    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("available");
    expect(
      screen.getByTestId("host-overview-update-now").hasAttribute("disabled"),
    ).toBe(true);

    gate.release();
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(false);
    });
    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("available");
    expect(
      screen.getByTestId("host-overview-update-now").hasAttribute("disabled"),
    ).toBe(false);
  });

  it("a retry of a check that failed with no catalog keeps the unreachable card, and a current answer then retires it", async () => {
    // Pins: the card must not unmount for the span of the retry. With no
    // catalog behind it TanStack drops `isError` the instant the retry starts
    // (`status` returns to pending), so only `checkSettledUnreachable`'s
    // settle counter keeps this answer from falling to the first load's
    // "checking", which draws no card.
    const gate = makeGate();
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.reject(new Error("host unreachable"));
          }
          return gate.promise.then(() => okAnswer(["1.5.0"], false));
        },
      },
    });
    await openUpdatesTab(fixture);

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("unreachable");
    expect(checkCalls).toBe(1);
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(false);
    });

    fireEvent.click(checkNow());
    await waitFor(() => expect(checkCalls).toBe(2));
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(true);
    });

    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("unreachable");

    // The retry answers with the version the host already runs: latest, which
    // is quiet, so the card goes away for the RIGHT reason and not before.
    gate.release();
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    });
    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).getByText("v1.5.0"),
      ).toBeTruthy();
    });
  });

  function includeReleaseCandidates(): HTMLElement {
    return screen.getByRole("checkbox", { name: "Include release candidates" });
  }

  it("shape A: ticking Include release candidates over a failed check with no catalog keeps the unreachable card (same node), and a current answer then retires it", async () => {
    // Pins: the unreachable card must survive a query-KEY change (the held
    // host), not only a retry of the same key - the new key has no data, no
    // error and a settle count of 0, so nothing on the observer says "failed".
    const gate = makeGate();
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.reject(new Error("host unreachable"));
          }
          return gate.promise.then(() => okAnswer(["1.5.0"], true));
        },
      },
    });
    await openUpdatesTab(fixture);

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("unreachable");
    expect(checkCalls).toBe(1);
    await waitFor(() => {
      expect(includeReleaseCandidates().hasAttribute("disabled")).toBe(false);
    });

    fireEvent.click(includeReleaseCandidates());
    await waitFor(() => expect(checkCalls).toBe(2));
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(true);
    });

    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("unreachable");

    // The new key answers with the version the host already runs: latest,
    // which is quiet, so the card goes away for the right reason.
    gate.release();
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    });
    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).getByText("v1.5.0"),
      ).toBeTruthy();
    });
  });

  it("shape A, the held ask rejects too: the unreachable card is the same node throughout and still unreachable after", async () => {
    // Pins: a key change whose own ask also fails never takes the card off
    // screen - the same node, not a removal and a re-insertion.
    const gate = makeGate();
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.reject(new Error("host unreachable"));
          }
          return gate.promise.then(() => {
            throw new Error("host unreachable");
          });
        },
      },
    });
    await openUpdatesTab(fixture);

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("unreachable");
    await waitFor(() => {
      expect(includeReleaseCandidates().hasAttribute("disabled")).toBe(false);
    });

    fireEvent.click(includeReleaseCandidates());
    await waitFor(() => expect(checkCalls).toBe(2));
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(true);
    });
    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("unreachable");

    gate.release();
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(false);
    });
    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("unreachable");
  });

  it("shape B: ticking Include release candidates over a failed re-check with a catalog retained keeps the unreachable card (same node) instead of describing the retained catalog", async () => {
    // Pins: placeholder data (the previous key's catalog, kept by
    // `keepPreviousData`) is NOT this key's data - without that the answer
    // falls back to the retained catalog's `available` while the new ask is
    // held. The first answer is `available` rather than current so the card
    // is on screen throughout and its kind visibly changes.
    const gate = makeGate();
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          if (checkCalls === 1) {
            return Promise.resolve(okAnswer(["1.6.0"], false));
          }
          if (checkCalls === 2) {
            return Promise.reject(new Error("host unreachable"));
          }
          return gate.promise.then(() => okAnswer(["1.6.0"], true));
        },
      },
    });
    await openUpdatesTab(fixture);

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("available");
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(false);
    });

    // Check now over the catalog; the re-check rejects: error over retained
    // data, and the same card now says so.
    fireEvent.click(checkNow());
    await waitFor(() => expect(checkCalls).toBe(2));
    await waitFor(() => {
      expect(card.getAttribute("data-answer")).toBe("unreachable");
    });
    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    await waitFor(() => {
      expect(includeReleaseCandidates().hasAttribute("disabled")).toBe(false);
    });

    // The key change: the old catalog is on screen as placeholder, the new
    // key has no error of its own, and the third ask is held.
    fireEvent.click(includeReleaseCandidates());
    await waitFor(() => expect(checkCalls).toBe(3));
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(true);
    });
    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
    expect(card.getAttribute("data-answer")).toBe("unreachable");

    // The new key answers with data of its own: the hold lifts and the card
    // is the catalog's answer again, on the same node.
    gate.release();
    await waitFor(() => {
      expect(card.getAttribute("data-answer")).toBe("available");
    });
    expect(screen.getByTestId("host-overview-answer-card")).toBe(card);
  });

  it("a scoped-host swap does not carry host A's unreachable card onto host B's first load", async () => {
    // Pins: one machine's failed check never puts an error card on the next
    // host - B's first load is quiet. (The panel remounts under
    // `key={scopeKey}` on a swap, so this pins the user-visible rule rather
    // than the hold's host key by itself.)
    const gateB = makeGate();
    let checksA = 0;
    let checksB = 0;
    const fixtureA = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checksA += 1;
          return Promise.reject(new Error("host unreachable"));
        },
      },
    });
    const fixtureB = buildOverviewHostFixture({
      hostId: "host-b",
      isLocalMachine: false,
      hostVersion: "1.5.0",
      overrideHandlers: {
        "host.update.check": () => {
          checksB += 1;
          return gateB.promise.then(() => okAnswer(["1.5.0"], false));
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    recordNegotiatedHostMethods("host-b", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixtureA.client);
    scopeOverrides.current = scopeFrom(
      "host-a",
      fixtureA,
      registryItemFor("host-a", "manual"),
      {},
    );
    const panel = renderPanelPersistent();
    await selectHostOverviewTab("updates");

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("unreachable");
    expect(checksA).toBe(1);

    hostBindingMock.current = bindingWith(fixtureB.client);
    scopeOverrides.current = scopeFrom(
      "host-b",
      fixtureB,
      registryItemFor("host-b", "manual"),
      {},
    );
    panel.rerender();

    // B's first check is in flight, held: Check now spinning is the sign.
    await waitFor(() => expect(checksB).toBe(1));
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(true);
    });
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(
      screen.getByTestId("host-overview-answer-live").childNodes,
    ).toHaveLength(0);

    gateB.release();
    await waitFor(() => {
      expect(checkNow().hasAttribute("disabled")).toBe(false);
    });
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(checksA).toBe(1);
  });
});

const DESKTOP_APP_SNAPSHOT: DesktopAppUpdateSnapshot = {
  sequence: 1,
  status: "up-to-date",
  currentVersion: "1.4.0",
  allowPrerelease: false,
  latestVersion: null,
  latestCompatibilityEpoch: null,
  downloadProgress: null,
  installBlockedReason: null,
  installGuidance: null,
  installInFlight: false,
  errorMessage: null,
  lastCheckedAt: null,
  lastCheckIntent: null,
};

class StubAppUpdatesBridge implements DesktopAppUpdatesBridge {
  /** Every snapshot load handed out, so a test can wait for their delivery. */
  readonly snapshotLoads: Promise<DesktopAppUpdateSnapshot>[] = [];
  readonly getSnapshot = vi.fn((): Promise<DesktopAppUpdateSnapshot> => {
    const load = Promise.resolve(DESKTOP_APP_SNAPSHOT);
    this.snapshotLoads.push(load);
    return load;
  });
  readonly checkForUpdates = vi.fn(
    (_intent: DesktopAppUpdateCheckIntent): Promise<DesktopAppUpdateSnapshot> =>
      Promise.resolve(DESKTOP_APP_SNAPSHOT),
  );
  readonly setAllowPrerelease = vi.fn(
    (): Promise<DesktopAppUpdateChannelChange> =>
      Promise.resolve({ outcome: "changed", snapshot: DESKTOP_APP_SNAPSHOT }),
  );
  readonly resolveCompatRecovery = vi.fn(
    (): Promise<DesktopCompatRecoveryPlan> =>
      Promise.resolve({
        route: "manual",
        rcCandidateVersion: null,
        stagedVersion: null,
      }),
  );
  readonly downloadUpdate = vi.fn(() => Promise.resolve(DESKTOP_APP_SNAPSHOT));
  readonly installUpdate = vi.fn(() => Promise.resolve(DESKTOP_APP_SNAPSHOT));
  onChange(handler: (snapshot: DesktopAppUpdateSnapshot) => void): {
    dispose(): void;
  } {
    queueMicrotask(() => handler(DESKTOP_APP_SNAPSHOT));
    return { dispose: () => undefined };
  }
}

/** `appUpdates` is not on `IRunnerHost`; the desktop shell adds it, so the
 * test assigns it onto the constructed host (the intersection is assignable). */
function makeDesktopRunnerHost(bridge: StubAppUpdatesBridge): IRunnerHost {
  return Object.assign(makeRunnerHost(), { appUpdates: bridge });
}

async function renderUpdatesTabFor(
  isLocalMachine: boolean,
  runnerHost: IRunnerHost,
): Promise<void> {
  const fixture = buildOverviewHostFixture({
    hostId: "host-a",
    isLocalMachine,
  });
  recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
  hostBindingMock.current = bindingWith(fixture.client);
  scopeOverrides.current = scopeFrom(
    "host-a",
    fixture,
    registryItemFor("host-a", "manual"),
    {
      host: hostScopeOptionFixture({
        hostId: "host-a",
        isLocalMachine,
        connectable: true,
        item: registryItemFor("host-a", "manual"),
      }),
    },
  );
  render(
    panelElement(
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      }),
      runnerHost,
    ),
  );
  await selectHostOverviewTab("updates");
  await screen.findByTestId("host-auto-update-host-a");
}

async function renderHeldUpdatesTab(input: {
  readonly trigger: "automatic" | "manual" | "support-floor";
  readonly busy: boolean;
  readonly busySessionCount: number;
  readonly sandbox?: boolean;
  readonly local?: boolean;
  readonly staged?: boolean;
  readonly displayName?: string;
  readonly continueCalls?: unknown[];
  readonly activateCalls?: unknown[];
  readonly phase?: "waiting-for-work" | "waiting-to-activate";
  readonly acceptedContinueParksForActivation?: boolean;
}): Promise<{ refreshStatus: () => Promise<void> }> {
  const hostId = "host-a";
  let busy = input.busy;
  let busySessionCount = input.busySessionCount;
  let operation = hostUpdateAttempt({
    attemptId: "attempt-held-update",
    generation: 7,
    sequence: 12,
    targetVersion: "1.6.0",
    trigger: input.trigger,
    phase: input.phase ?? "waiting-for-work",
    execution: "parked",
    continuation:
      input.phase === "waiting-to-activate" ? "activate" : "resume-apply",
    liveness: "parked",
    busySessionCount: input.busySessionCount,
  });
  const fixture = buildOverviewHostFixture({
    hostId,
    isLocalMachine: input.local ?? false,
    effectiveName: input.displayName ?? hostId,
    hostVersion: "1.5.0",
    installation: input.staged
      ? managedHostInstallation(
          hostInstallRecord("1.5.0", null),
          hostStagedRecord("1.6.0"),
        )
      : undefined,
    overrideHandlers: {
      "host.status": () => ({
        ...parkedHostStatus(operation, busy, busySessionCount),
        // The coarse marker acknowledges an accepted dispatch even while the
        // detailed record describes the park that follows it.
        updateProgress: { state: "updating" as const, error: null },
      }),
      ...(input.continueCalls === undefined
        ? {}
        : {
            "host.update.continue": (request: unknown) => {
              input.continueCalls?.push(request);
              if (input.acceptedContinueParksForActivation === true) {
                operation = hostUpdateAttempt({
                  attemptId: "attempt-held-update",
                  generation: 7,
                  sequence: 13,
                  targetVersion: "1.6.0",
                  trigger: input.trigger,
                  phase: "waiting-to-activate",
                  execution: "parked",
                  continuation: "activate",
                  liveness: "parked",
                  busySessionCount: 0,
                });
                busy = false;
                busySessionCount = 0;
              }
              return {
                outcome: "accepted" as const,
                attemptId: "attempt-held-update",
              };
            },
          }),
      ...(input.activateCalls === undefined
        ? {}
        : {
            "host.update.activate": (request: unknown) => {
              input.activateCalls?.push(request);
              return {
                outcome: "accepted" as const,
                attemptId: "attempt-held-update",
              };
            },
          }),
    },
  });
  const item = input.sandbox
    ? sandboxItemFor(hostId, "auto", "current")
    : registryItemFor(hostId, "auto");
  const host = hostScopeOptionFixture({
    hostId,
    isLocalMachine: input.local ?? false,
    connectable: true,
    item,
    kind: input.sandbox ? "sandbox" : "personal",
    version: "1.5.0",
    sandbox: input.sandbox
      ? {
          state: "awake",
          registryState: "awake",
          frozen: false,
          summary: null,
          teamOwned: false,
          ownerKind: "user",
        }
      : null,
  });
  recordOverviewHostMethods(
    hostId,
    [...ALL_OVERVIEW_METHODS, "host.update.continue", "host.update.activate"],
    2,
    6,
  );
  hostBindingMock.current = bindingWith(fixture.client);
  scopeOverrides.current = {
    ...scopeFrom(hostId, fixture, item, {}),
    host,
  };
  const runnerHost =
    input.local === true
      ? makeDesktopRunnerHost(new StubAppUpdatesBridge())
      : makeRunnerHost();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(panelElement(queryClient, runnerHost));
  await selectHostOverviewTab("updates");
  return {
    refreshStatus: async () => {
      await queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(hostId, "host.status"),
      });
    },
  };
}

describe("<HostSettingsPanel /> Overview ▸ Updates tab, update row", () => {
  it("omits the desktop app row for the local host when the updater is idle", async () => {
    const bridge = new StubAppUpdatesBridge();
    await renderUpdatesTabFor(true, makeDesktopRunnerHost(bridge));
    await waitFor(() => {
      expect(bridge.getSnapshot).toHaveBeenCalled();
    });
    await act(async () => {
      await Promise.all(bridge.snapshotLoads);
    });
    expect(screen.queryByTestId("host-overview-desktop-app-row")).toBeNull();
  });

  it("omits the desktop app row for a remote host even with the desktop bridge", async () => {
    const bridge = new StubAppUpdatesBridge();
    await renderUpdatesTabFor(false, makeDesktopRunnerHost(bridge));
    // Same setup as the local case, which does render the row, and the row
    // draws nothing until the app's snapshot has loaded. So the absence is
    // read only after that load has been delivered and rendered: it is the
    // isLocalMachine gate, not a missing bridge or a snapshot still in flight.
    await waitFor(() => {
      expect(bridge.getSnapshot).toHaveBeenCalled();
    });
    await act(async () => {
      await Promise.all(bridge.snapshotLoads);
    });
    expect(screen.queryByTestId("host-overview-desktop-app-row")).toBeNull();
  });

  it("omits the desktop app row when there is no desktop bridge", async () => {
    await renderUpdatesTabFor(true, makeRunnerHost());
    expect(screen.queryByTestId("host-overview-desktop-app-row")).toBeNull();
  });

  it("shows a staged automatic park on a sandbox as a ready Restart row", async () => {
    await renderHeldUpdatesTab({
      trigger: "automatic",
      busy: true,
      busySessionCount: 2,
      sandbox: true,
      staged: true,
      displayName: "Build sandbox",
    });

    const row = await screen.findByRole("group", { name: "Build sandbox" });
    const readyState = within(row).getByTestId(
      "host-overview-machine-update-state",
    );
    await waitFor(() => expect(readyState.textContent).toBe("v1.6.0 ready"));
    expect(
      within(row).getByText(
        "This sandbox is on v1.5.0. Restart it to install the update.",
      ),
    ).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Restart" })).toBeTruthy();
    expect(screen.queryByTestId("host-overview-operation-phase")).toBeNull();
  });

  it("shows an unstaged support-floor park on a computer with Restart and asks before ending sessions", async () => {
    const continueCalls: unknown[] = [];
    await renderHeldUpdatesTab({
      trigger: "support-floor",
      busy: true,
      busySessionCount: 2,
      displayName: "Build machine",
      continueCalls,
    });

    const row = await screen.findByRole("group", { name: "Build machine" });
    expect(await within(row).findByText("v1.6.0 available")).toBeTruthy();
    expect(within(row).getByText("This computer is on v1.5.0.")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Restart" }));

    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    expect(dialog.textContent).toContain("ends 2 sessions");
    expect(continueCalls).toEqual([]);
    fireEvent.click(within(dialog).getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(continueCalls).toEqual([
        {
          attemptId: "attempt-held-update",
          force: true,
          expected: { generation: 7, sequence: 12 },
        },
      ]);
    });
  });

  it("shows an unstaged automatic activation park as ready and activates only after busy consent", async () => {
    const activateCalls: unknown[] = [];
    await renderHeldUpdatesTab({
      trigger: "automatic",
      phase: "waiting-to-activate",
      busy: true,
      busySessionCount: 2,
      sandbox: true,
      displayName: "Build sandbox",
      activateCalls,
    });

    const row = await screen.findByRole("group", { name: "Build sandbox" });
    const readyState = within(row).getByTestId(
      "host-overview-machine-update-state",
    );
    await waitFor(() => expect(readyState.textContent).toBe("v1.6.0 ready"));
    expect(
      within(row).getByText(
        "This sandbox is on v1.5.0. Restart it to install the update.",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();

    await selectHostOverviewTab("installation");
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    await selectHostOverviewTab("updates");
    fireEvent.click(within(row).getByRole("button", { name: "Restart" }));
    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    expect(dialog.textContent).toContain("ends 2 sessions");
    expect(`${row.textContent} ${dialog.textContent}`).not.toMatch(/host/i);
    expect(activateCalls).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Restart" }));
    await waitFor(() => {
      expect(activateCalls).toEqual([
        {
          attemptId: "attempt-held-update",
          force: true,
          expected: { generation: 7, sequence: 12 },
        },
      ]);
    });
  });

  it("activates an idle support-floor park without force or a dialog", async () => {
    const activateCalls: unknown[] = [];
    await renderHeldUpdatesTab({
      trigger: "support-floor",
      phase: "waiting-to-activate",
      busy: false,
      busySessionCount: 0,
      displayName: "Quiet machine",
      activateCalls,
    });

    const row = await screen.findByRole("group", { name: "Quiet machine" });
    const readyState = within(row).getByTestId(
      "host-overview-machine-update-state",
    );
    await waitFor(() => expect(readyState.textContent).toBe("v1.6.0 ready"));
    expect(
      within(row).getByText(
        "This computer is on v1.5.0. Restart it to install the update.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Restart" }));
    await waitFor(() => {
      expect(activateCalls).toEqual([
        {
          attemptId: "attempt-held-update",
          force: false,
          expected: { generation: 7, sequence: 12 },
        },
      ]);
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  it("keeps the manual activation park in the operation card", async () => {
    await renderHeldUpdatesTab({
      trigger: "manual",
      phase: "waiting-to-activate",
      busy: true,
      busySessionCount: 2,
    });

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(within(card).getByRole("button", { name: "Restart" })).toBeTruthy();
    expect(screen.queryByTestId("host-overview-machine-update-row")).toBeNull();
    await selectHostOverviewTab("installation");
    expect(screen.getByTestId("host-overview-operation-card")).toBe(card);
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  it("does not auto-open when this panel's accepted work continuation parks the same attempt for activation", async () => {
    const continueCalls: unknown[] = [];
    const activateCalls: unknown[] = [];
    const { refreshStatus } = await renderHeldUpdatesTab({
      trigger: "automatic",
      busy: true,
      busySessionCount: 2,
      displayName: "Build machine",
      continueCalls,
      activateCalls,
      acceptedContinueParksForActivation: true,
    });

    const row = await screen.findByRole("group", { name: "Build machine" });
    expect(await within(row).findByText("v1.6.0 available")).toBeTruthy();
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Restart" }));
    const dialog = await screen.findByTestId("host-busy-force-defer-dialog");
    fireEvent.click(within(dialog).getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(continueCalls).toEqual([
        {
          attemptId: "attempt-held-update",
          force: true,
          expected: { generation: 7, sequence: 12 },
        },
      ]);
    });

    await refreshStatus();
    await waitFor(() => {
      expect(
        within(row).getByTestId("host-overview-machine-update-state")
          .textContent,
      ).toBe("v1.6.0 ready");
      expect(
        within(row)
          .getByTestId("host-overview-machine-update-action")
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
    expect(activateCalls).toEqual([]);
  });

  it("continues an automatic park without force or a dialog when Restart finds the machine idle", async () => {
    const continueCalls: unknown[] = [];
    await renderHeldUpdatesTab({
      trigger: "automatic",
      busy: false,
      busySessionCount: 0,
      staged: true,
      displayName: "Quiet machine",
      continueCalls,
    });

    const row = await screen.findByRole("group", { name: "Quiet machine" });
    const readyState = within(row).getByTestId(
      "host-overview-machine-update-state",
    );
    await waitFor(() => expect(readyState.textContent).toBe("v1.6.0 ready"));
    expect(
      within(row).getByText(
        "This computer is on v1.5.0. Restart it to install the update.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Restart" }));
    await waitFor(() => {
      expect(continueCalls).toEqual([
        {
          attemptId: "attempt-held-update",
          force: false,
          expected: { generation: 7, sequence: 12 },
        },
      ]);
    });
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  it("keeps a manual park in the operation card and shows no machine update row", async () => {
    await renderHeldUpdatesTab({
      trigger: "manual",
      busy: true,
      busySessionCount: 2,
    });

    expect(
      await screen.findByText("Update waits for 2 sessions to finish"),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-overview-machine-update-row")).toBeNull();
  });

  it("does not show the host update row on the desktop app's own machine", async () => {
    await renderHeldUpdatesTab({
      trigger: "automatic",
      busy: true,
      busySessionCount: 2,
      local: true,
      staged: true,
    });

    expect(
      await screen.findByText("Update waits for 2 sessions to finish"),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-overview-machine-update-row")).toBeNull();
  });

  it("keeps an automatic activation park on the desktop app's machine in the operation card", async () => {
    await renderHeldUpdatesTab({
      trigger: "automatic",
      phase: "waiting-to-activate",
      busy: true,
      busySessionCount: 2,
      local: true,
      displayName: "This computer",
    });

    expect(
      await screen.findByTestId("host-overview-operation-card"),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-overview-machine-update-row")).toBeNull();
    expect(screen.queryByTestId("host-busy-force-defer-dialog")).toBeNull();
  });

  it("shows the waiting notice on Installation for manual parks, but not automatic parks covered by the Updates row", async () => {
    await renderHeldUpdatesTab({
      trigger: "automatic",
      busy: true,
      busySessionCount: 2,
      displayName: "Automatic machine",
    });

    expect(
      await screen.findByTestId("host-overview-machine-update-row"),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();
    await selectHostOverviewTab("installation");
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();

    cleanup();
    await renderHeldUpdatesTab({
      trigger: "manual",
      busy: true,
      busySessionCount: 2,
      displayName: "Manual machine",
    });
    await selectHostOverviewTab("installation");

    const manualWait = await screen.findByText(
      "Update waits for 2 sessions to finish",
    );
    expect(manualWait).toBeTruthy();
    expect(
      await screen.findByTestId("host-overview-operation-card"),
    ).toBeTruthy();
  });
});
