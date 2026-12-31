/**
 * The computer picked on the Start page never changes by itself. Asleep, a
 * sandbox stays picked and is staged, so Send wakes it while the person's own
 * computer creates the task; offline or gone, Send is refused.
 */
import { moveComputer } from "@/components/epic-canvas/__tests__/computer-move-fixture";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useComposerPlacement } from "@/hooks/host/use-composer-placement";
import { useStageRestingPick } from "@/hooks/sandboxes/use-task-sandbox-placement";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  letGoOfPickedSandbox,
  readComposerHostIdSnapshot,
} from "@/lib/composer/composer-host-snapshot";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resolveLandingPlacement } from "@/lib/composer/landing-placement";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

vi.mock("@/lib/composer/new-bot-account-facts", async (importOriginal) =>
  (await import("./new-task-host-seams")).newAccountFactsModule(
    await importOriginal(),
  ),
);
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (await import("./new-task-host-seams")).newBotHostModule(),
);
vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => "tab-test",
  generateBrowserTabId: () => "page-test",
  subscribeBrowserTabId: () => () => {},
}));
let spine: HostClient<HostRpcRegistry> | null = null;
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    spine?.createRequesterForHostId(hostId) ?? {
      getActiveHostId: () => hostId ?? "app-wide-mutable",
    },
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));

const COMPOSER = composerSurfaceKey("tab-test");
const OWN = "host-own";
const SANDBOX = "host-sandbox";
const ACCOUNT = "user-me";

type SandboxState = "awake" | "suspended";

function sandboxRow(state: SandboxState): HostScopeOption {
  return hostScopeOptionFixture({
    hostId: SANDBOX,
    name: "Build box",
    isLocalMachine: false,
    kind: "sandbox",
    item: {
      hostId: SANDBOX,
      displayName: "Build box",
      platform: "linux-x64",
      kind: "sandbox",
      publicKey: "pk",
      createdAt: "2026-01-01T00:00:00Z",
      updatePolicy: "manual",
      owner: { kind: "user", id: ACCOUNT },
      status: {
        connectivity: "connectable",
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.5.0",
        lastSeenAt: null,
      },
    },
    sandbox: {
      state,
      registryState: state,
      frozen: false,
      teamOwned: false,
      ownerKind: "user",
      summary: sandboxSummaryFixture({ hostId: SANDBOX, state }),
    },
  });
}

const OWN_ENTRY = {
  hostId: OWN,
  kind: "local",
  teamOwned: false,
  route: "relay",
} as const;
const SANDBOX_ENTRY = {
  hostId: SANDBOX,
  kind: "remote",
  teamOwned: false,
  route: "relay",
} as const;

/** The person's own computer and the sandbox, both connected. */
function mountFleet() {
  const authority = mountTestSelectionAuthority({
    hosts: [OWN_ENTRY, SANDBOX_ENTRY],
    accountId: ACCOUNT,
    localHostId: OWN,
    readyComputers: [OWN, SANDBOX],
  });
  authority.publishRegistry([OWN, SANDBOX]);
  return {
    sandboxOffline: () => authority.goCold(SANDBOX),
    sandboxBack: () => authority.connectComputer(SANDBOX),
    sandboxGone: () => {
      authority.publishFleet([OWN_ENTRY], OWN);
      authority.publishRegistry([OWN]);
    },
  };
}

function pickSandbox(): void {
  useSurfaceHostSelectionStore.getState().setSelection(COMPOSER, SANDBOX);
}

/** The Start page: its placement, and the list its picker shows. */
function startPage(row: HostScopeOption | null) {
  const view = renderHook(
    (props: { readonly row: HostScopeOption | null }) => {
      useStageRestingPick({
        surfaceKey: COMPOSER,
        hosts: props.row === null ? [] : [props.row],
        active: true,
      });
      return useComposerPlacement(null, null);
    },
    { initialProps: { row } },
  );
  return {
    list: (next: HostScopeOption | null) => view.rerender({ row: next }),
    /** The computer a task would be created on, as every reader answers it. */
    createsOn: () => {
      const { pin, submitTarget } = view.result.current;
      expect(pin.readResolvedHostId()).toBe(submitTarget.resolvedHostId);
      expect(readComposerHostIdSnapshot(null)).toBe(
        submitTarget.resolvedHostId,
      );
      const placement = resolveLandingPlacement(submitTarget);
      return placement.kind === "ready" ? placement.hostId : "refused";
    },
    shownHostId: () => view.result.current.pin.resolvedHostId,
  };
}

function stagedSandboxHostId(): string | null {
  const target = readStagedSandbox(COMPOSER)?.target;
  return target?.kind === "existing" ? target.hostId : null;
}

function pickedHostId(): string | undefined {
  return useSurfaceHostSelectionStore.getState().selections[COMPOSER];
}

function installRequester(listed: () => boolean): void {
  spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "request",
      handlers: {},
    }),
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (id) =>
      listed() && id === mockRemoteHostEntry.hostId
        ? mockRemoteHostEntry
        : null,
  });
}

function reset(): void {
  useSurfaceHostSelectionStore.getState().resetForTests();
  useStagedSandboxStore.setState({ bySurface: {} });
}

function signIn(userId: string): void {
  useAuthStore.setState({
    profile: {
      userId,
      userName: "Me",
      email: "me@example.test",
      avatarUrl: null,
    },
  });
}

beforeEach(() => {
  reset();
  signIn(ACCOUNT);
});

afterEach(() => {
  cleanup();
  spine = null;
  reset();
  useAuthStore.setState({ profile: null });
});

describe("the computer picked on the Start page", () => {
  it("keeps the Start page computer through a move without authorizing a send", () => {
    useAuthStore.setState({
      contextMetadata: { userId: ACCOUNT, username: ACCOUNT },
    });
    const authority = mountTestSelectionAuthority({
      hosts: [OWN_ENTRY],
      accountId: ACCOUNT,
      localHostId: OWN,
      readyComputers: [OWN],
    });
    authority.publishRegistry([OWN]);
    const { result } = renderHook(() => useComposerPlacement(null, null));
    expect(result.current.target.resolvedHostId).toBe(OWN);
    const finish = moveComputer(OWN, ACCOUNT, "team");
    act(() => {
      authority.publishFleet([], null);
      authority.publishRegistry([]);
    });
    expect(result.current.target.resolvedHostId).toBe(OWN);
    expect(resolveLandingPlacement(result.current.submitTarget).kind).not.toBe(
      "ready",
    );
    finish();
    expect(result.current.target.resolvedHostId).toBeNull();
  });

  it.each(["empty", "nonempty"])(
    "ignores the previous account's %s list when sending to a named computer",
    (list) => {
      const remote = mockRemoteHostEntry.hostId;
      let listed = false;
      installRequester(() => listed);
      const hosts = list === "empty" ? [] : [OWN_ENTRY];
      const authority = mountTestSelectionAuthority({
        hosts,
        accountId: ACCOUNT,
        localHostId: list === "empty" ? null : OWN,
      });
      authority.publishRegistry(hosts.map((host) => host.hostId));
      const { result } = renderHook(() => useComposerPlacement(remote, null));
      const send = () => resolveLandingPlacement(result.current.submitTarget);
      expect(result.current.submitTarget.namedHostDead).toBe(true);
      act(() => signIn("other-account"));
      expect(send()).toEqual({
        kind: "refused",
        message:
          "The selected device isn't connected yet. Wait for it to come up and send again.",
      });
      listed = true;
      expect(send()).toMatchObject({ kind: "ready", hostId: remote });
    },
  );

  it.each(["picked", "named"])(
    "keeps a %s computer while the account list is loading",
    (choice) => {
      const remote = mockRemoteHostEntry.hostId;
      let listed = true;
      installRequester(() => listed);
      const authority = mountTestSelectionAuthority({
        hosts: [],
        accountId: ACCOUNT,
        discovery: "pending",
      });
      authority.publishRegistry(null);
      if (choice === "picked") {
        useSurfaceHostSelectionStore.getState().setSelection(COMPOSER, remote);
      }
      const { result } = renderHook(() =>
        useComposerPlacement(choice === "named" ? remote : null, null),
      );
      const send = () => resolveLandingPlacement(result.current.submitTarget);
      // Receiving this machine's lease must not break a working requester.
      expect(send()).toMatchObject({ kind: "ready", hostId: remote });
      act(() => {
        authority.publishFleet([OWN_ENTRY], OWN);
        authority.connectComputer(OWN);
        authority.publishRegistry(null);
      });
      expect(send()).toMatchObject({ kind: "ready", hostId: remote });
      listed = false;
      expect(result.current.submitTarget.resolvedHostId).toBe(remote);
      expect(send()).toEqual({
        kind: "refused",
        message:
          "The selected device isn't connected yet. Wait for it to come up and send again.",
      });

      // The requester's directory can learn the address before the account read completes.
      listed = true;
      expect(send()).toMatchObject({ kind: "ready", hostId: remote });
      act(() => {
        authority.publishFleet(
          [OWN_ENTRY, { ...SANDBOX_ENTRY, hostId: remote }],
          OWN,
        );
        authority.connectComputer(remote);
        authority.goCold(remote);
        authority.publishRegistry(null);
      });
      const offline = {
        kind: "refused",
        message:
          "The selected device is offline. Start this from another device, or try again once it's back.",
      };
      expect(send()).toEqual(offline);
      act(() => {
        authority.publishFleet([OWN_ENTRY], OWN);
        authority.publishRegistry([OWN]);
      });
      expect(result.current.submitTarget.resolvedHostId).toBe(remote);
      expect(send()).toEqual(offline);
      act(() => {
        authority.publishFleet([], null);
        authority.publishRegistry([]);
      });
      expect(result.current.submitTarget.resolvedHostId).toBe(remote);
      expect(send()).toEqual(offline);
    },
  );

  it("stays the picked sandbox when it falls asleep, and Send wakes it", () => {
    const fleet = mountFleet();
    pickSandbox();
    const page = startPage(sandboxRow("awake"));
    expect(page.createsOn()).toBe(SANDBOX);

    // Its connection goes first; the list says why a moment later.
    act(() => {
      fleet.sandboxOffline();
    });
    expect(page.shownHostId()).toBe(SANDBOX);
    expect(page.createsOn()).toBe("refused");

    page.list(sandboxRow("suspended"));
    expect(stagedSandboxHostId()).toBe(SANDBOX);
    expect(page.createsOn()).toBe(OWN);
    expect(pickedHostId()).toBe(SANDBOX);

    // Awake again, the same pick answers itself.
    page.list(sandboxRow("awake"));
    expect(stagedSandboxHostId()).toBe(SANDBOX);
    act(() => {
      fleet.sandboxBack();
    });
    expect(stagedSandboxHostId()).toBeNull();
    expect(page.createsOn()).toBe(SANDBOX);
  });

  it("creates the task on the person's own computer when the sleeping sandbox still holds its connection", () => {
    mountFleet();
    pickSandbox();
    const page = startPage(sandboxRow("suspended"));

    expect(stagedSandboxHostId()).toBe(SANDBOX);
    expect(page.createsOn()).toBe(OWN);
  });

  it("stages the sleeping sandbox again once a Send took its stage", () => {
    mountFleet().sandboxOffline();
    pickSandbox();
    const page = startPage(sandboxRow("suspended"));
    act(() => useStagedSandboxStore.getState().clear(COMPOSER));

    expect(stagedSandboxHostId()).toBe(SANDBOX);
    expect(page.createsOn()).toBe(OWN);
  });

  it("stays picked and refuses Send once the sandbox has left the account", () => {
    const fleet = mountFleet();
    pickSandbox();
    const page = startPage(sandboxRow("awake"));
    act(() => {
      fleet.sandboxGone();
    });
    page.list(null);

    expect(pickedHostId()).toBe(SANDBOX);
    expect(page.shownHostId()).toBe(SANDBOX);
    expect(page.createsOn()).toBe("refused");
  });

  it("refuses Send once the sandbox is deleted in its sleep", () => {
    const fleet = mountFleet();
    fleet.sandboxOffline();
    pickSandbox();
    const page = startPage(sandboxRow("suspended"));
    expect(stagedSandboxHostId()).toBe(SANDBOX);
    act(() => {
      fleet.sandboxGone();
    });
    page.list(null);

    expect(stagedSandboxHostId()).toBeNull();
    expect(page.shownHostId()).toBe(SANDBOX);
    expect(page.createsOn()).toBe("refused");
  });

  it("goes to the person's own computer on Use another host, and the sleeping sandbox doesn't come back", () => {
    mountFleet().sandboxOffline();
    pickSandbox();
    const page = startPage(sandboxRow("suspended"));
    act(() => {
      letGoOfPickedSandbox(COMPOSER, null);
      void useStagedSandboxStore.getState().pick(COMPOSER, null, null);
    });

    expect(pickedHostId()).toBeUndefined();
    expect(stagedSandboxHostId()).toBeNull();
    expect(page.createsOn()).toBe(OWN);
  });

  it("keeps a computer that serves on Use another host beside a sandbox that isn't the pick", () => {
    mountFleet();
    pickSandbox();
    const page = startPage(sandboxRow("awake"));
    act(() => letGoOfPickedSandbox(COMPOSER, "another-sandbox"));

    expect(page.createsOn()).toBe(SANDBOX);
  });

  it("drops the sleeping sandbox's stage when another computer is picked", () => {
    mountFleet().sandboxOffline();
    pickSandbox();
    const page = startPage(sandboxRow("suspended"));
    act(() =>
      useSurfaceHostSelectionStore.getState().setSelection(COMPOSER, OWN),
    );

    expect(stagedSandboxHostId()).toBeNull();
    expect(page.createsOn()).toBe(OWN);
  });
});
