import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  personalSandboxEntry,
  poolEntry,
  sandboxFacts,
  teamSandboxEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  readChatOwnerPoolState,
  useChatOwnerPoolState,
  type ChatOwnerPoolState,
} from "@/lib/chats/chat-owner-pool-state";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  forgetListedSandboxStates,
  recordListedSandboxStates,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const world = vi.hoisted(
  (): {
    pool: boolean;
    sessions: Set<string>;
    directory: HostDirectoryService | null;
  } => ({ pool: true, sessions: new Set(), directory: null }),
);

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        actual.createHostRpcTierPlan(world.pool ? poolEntry : null),
    };
  },
);

vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote")
    >()),
    hasReadyRemoteSession: (hostId: string) => world.sessions.has(hostId),
  }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ directory: world.directory }),
}));

const HOST_ID = personalSandboxEntry.hostId;

class HostList extends HostDirectoryService {
  constructor(private readonly row: HostDirectoryEntry) {
    super({
      runnerHost: createFakeRunnerHost({}),
      remoteFetcher: null,
      onRegistryPollTick: null,
      authContextId: null,
      credentialGeneration: null,
      localHostIdSeeder: () => Promise.resolve(null),
    });
  }

  override findById(): HostDirectoryEntry {
    return this.row;
  }
}

/** The person's own sandbox as the host list has it. */
function hostRow(state: HostSandboxState): RemoteHostDirectoryEntry {
  return {
    ...personalSandboxEntry,
    sandbox: { ...sandboxFacts(null), state },
  };
}

function listSays(state: HostSandboxState): void {
  recordListedSandboxStates([
    sandboxSummaryFixture({ hostId: HOST_ID, state }),
  ]);
}

/** The app lost the sandbox and was refused until it took the sandbox for dead. */
function loseSandbox(): void {
  mountTestSelectionAuthority({ hosts: [fleetHost(HOST_ID, "remote")] }).goCold(
    HOST_ID,
  );
}

function read(row: HostDirectoryEntry): ChatOwnerPoolState {
  return readChatOwnerPoolState(row.hostId, new HostList(row));
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: userId + "@example.test" },
      { userId, username: userId },
      [],
    );
}

beforeEach(() => {
  signIn("user-a");
  world.pool = true;
  world.sessions = new Set([POOL_HOST_ID]);
  forgetListedSandboxStates();
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
});

describe("how a person's own sandbox's chat is read", () => {
  it.each<{
    readonly list: HostSandboxState;
    readonly session: boolean;
    readonly lease: "dead" | null;
    readonly cloud: boolean;
    readonly answer: ChatOwnerPoolState;
  }>([
    { list: "awake", session: true, lease: null, cloud: true, answer: "ready" },
    {
      list: "suspended",
      session: true,
      lease: "dead",
      cloud: false,
      answer: "ready",
    },
    {
      list: "suspended",
      session: false,
      lease: null,
      cloud: true,
      answer: "offline",
    },
    {
      list: "suspending",
      session: false,
      lease: null,
      cloud: true,
      answer: "offline",
    },
    {
      list: "starting",
      session: false,
      lease: null,
      cloud: true,
      answer: "offline",
    },
    {
      list: "awake",
      session: false,
      lease: "dead",
      cloud: true,
      answer: "offline",
    },
    {
      list: "awake",
      session: false,
      lease: null,
      cloud: true,
      answer: "connecting",
    },
    {
      list: "awake",
      session: false,
      lease: null,
      cloud: false,
      answer: "holding",
    },
  ])(
    "answers $answer for a sandbox listed $list (session: $session, lease: $lease, cloud: $cloud)",
    ({ list, session, lease, cloud, answer }) => {
      listSays(list);
      world.sessions = new Set([
        ...(cloud ? [POOL_HOST_ID] : []),
        ...(session ? [HOST_ID] : []),
      ]);
      if (lease === "dead") loseSandbox();

      expect(read(hostRow(list))).toBe(answer);
    },
  );

  it.each<{
    readonly list: HostSandboxState;
    readonly host: HostSandboxState;
    readonly answer: ChatOwnerPoolState;
  }>([
    { list: "awake", host: "suspended", answer: "connecting" },
    { list: "suspended", host: "awake", answer: "offline" },
  ])(
    "believes the sandbox list's $list over the host list's $host",
    ({ list, host, answer }) => {
      listSays(list);

      expect(read(hostRow(host))).toBe(answer);
    },
  );

  it.each<{
    readonly when: string;
    readonly arrange: () => void;
  }>([
    { when: "was not read yet", arrange: () => undefined },
    {
      when: "failed to read after it had answered",
      arrange: () => {
        listSays("suspended");
        forgetListedSandboxStates();
      },
    },
    {
      when: "was read for another account",
      arrange: () => {
        listSays("suspended");
        signIn("user-b");
      },
    },
  ])("takes the host list's state while the list $when", ({ arrange }) => {
    arrange();

    expect(read(hostRow("awake"))).toBe("connecting");
  });

  it.each([
    { kind: "a chat on Traycer cloud itself", row: poolEntry, pool: true },
    { kind: "a build with no pool", row: hostRow("suspended"), pool: false },
  ])("reads no copy for $kind", ({ row, pool }) => {
    world.pool = pool;

    expect(read(row)).toBe("legacy");
  });

  it("reads a team's sandbox by the same rule", () => {
    listSays("suspended");

    expect(read({ ...teamSandboxEntry, hostId: HOST_ID })).toBe("offline");
  });

  it("answers again when only the sandbox list changes", () => {
    listSays("suspended");
    world.directory = new HostList(hostRow("suspended"));
    const hook = renderHook(() => useChatOwnerPoolState(HOST_ID));
    expect(hook.result.current).toBe("offline");

    act(() => listSays("awake"));

    expect(hook.result.current).toBe("connecting");
  });
});
