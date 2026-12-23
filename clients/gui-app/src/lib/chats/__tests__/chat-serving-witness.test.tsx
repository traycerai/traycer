import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  FakeStreamClient,
  FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type {
  StatusChangeHandler,
  StreamCloseReason,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  personalSandboxEntry,
  poolEntry,
  remoteEntry,
  sandboxFacts,
  teamSandboxEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import {
  ChatServingWitnessContext,
  useChatEvictionServing,
  useChatServing,
  useChatServingHostId,
  readChatServingForOpen,
  type ChatServingFacts,
  type ChatServingForOpen,
  useChatServingSettled,
  type ChatEvictionServing,
} from "@/lib/chats/chat-serving-witness";
import { holdChatOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import {
  beginChatLiveMove,
  failChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createRecordingAccountingPort } from "@/stores/epics/open-epic/test-support/accounting-port-fixture";

const CHAT: ChatServingKey = {
  hostId: "host-sandbox",
  epicId: "epic-1",
  chatId: "chat-1",
};

const state = vi.hoisted(
  (): {
    entry: HostDirectoryEntry | null;
    armChats: readonly CloudChatSummary[];
  } => ({ entry: null, armChats: [] }),
);

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => state.entry,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () => actual.createHostRpcTierPlan(poolEntry),
    };
  },
);

vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => state.armChats,
}));

/** A fake session that also lets a test close it with a reason. */
class StatusDrivableSession extends FakeStreamSession {
  private statusListener: StatusChangeHandler | null = null;

  override onStatusChange(handler: StatusChangeHandler): void {
    this.statusListener = handler;
    super.onStatusChange(handler);
  }

  closeWith(reason: StreamCloseReason): void {
    this.statusListener?.("closed", reason, null, null);
  }
}

class StatusDrivableClient extends FakeStreamClient {
  readonly drivable: StatusDrivableSession[] = [];

  override subscribe(method: string, params: unknown): StatusDrivableSession {
    const session = new StatusDrivableSession();
    this.drivable.push(session);
    this.subscribes.push({ method, params });
    session.emitStatus("open");
    return session;
  }
}

const NOT_VISIBLE: StreamCloseReason = {
  kind: "fatalError",
  signInVerdict: null,
  details: {
    code: "CHAT_NOT_VISIBLE",
    reason: "chat is not published yet",
    incompatibleMethods: null,
    upgradeGuidance: null,
  },
};

const LIVE: ChatServing = {
  ownerHostId: CHAT.hostId,
  state: "live",
  catchingUp: null,
};

function servingFrame(serving: ChatServing) {
  return { kind: "serving", hasBinaryPayload: false, serving };
}

function armRow(chatId: string): CloudChatSummary {
  return {
    identity: { taskId: CHAT.epicId, chatId, ownerUserId: "viewer-1" },
    ownerHostId: CHAT.hostId,
    createdAt: 1,
    visibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: true,
  };
}

interface Reading {
  readonly holder: string;
  readonly serving: ChatServing | null;
  readonly settled: boolean;
}

/** Every render of every holder, in order. */
const readings: Reading[] = [];

function Holder({ name }: { readonly name: string }): ReactNode {
  const serving = useChatServing(CHAT);
  const settled = useChatServingSettled(CHAT);
  readings.push({ holder: name, serving, settled });
  return null;
}

function Tree({ witness }: { readonly witness: PoolChatServingWitness }) {
  return (
    <ChatServingWitnessContext.Provider value={witness}>
      <Holder name="a" />
      <Holder name="b" />
    </ChatServingWitnessContext.Provider>
  );
}

function setup() {
  state.entry = remoteEntry(CHAT.hostId, sandboxFacts("team-1"));
  state.armChats = [];
  readings.length = 0;
  const client = new StatusDrivableClient(true);
  const witness = new PoolChatServingWitness();
  witness.setStreamClient(client, null);
  const view = render(<Tree witness={witness} />);
  return { client, witness, view };
}

describe("a chat's serving witness across the chat reaching the environment arm", () => {
  afterEach(() => {
    cleanup();
    state.entry = null;
    state.armChats = [];
    readings.length = 0;
  });

  it("keeps a live reading on every render when the row appears on a healthy stream", () => {
    const { client, witness, view } = setup();
    expect(client.subscribes).toHaveLength(1);

    act(() => {
      client.drivable[0]?.emit(servingFrame(LIVE), null);
    });
    readings.length = 0;

    state.armChats = [armRow(CHAT.chatId)];
    view.rerender(<Tree witness={witness} />);

    expect(readings.length).toBeGreaterThan(0);
    for (const reading of readings) {
      expect(reading.settled).toBe(true);
      expect(reading.serving).toEqual(LIVE);
    }
    expect(client.subscribes).toHaveLength(1);
    expect(client.drivable[0]?.closed).toBe(false);
    witness.dispose();
  });

  it("reopens once when the row appears after the pool ended the stream, and every holder reads the new frame", () => {
    const { client, witness, view } = setup();
    expect(client.subscribes).toHaveLength(1);
    expect(readings.at(-1)?.settled).toBe(false);

    act(() => {
      client.drivable[0]?.closeWith(NOT_VISIBLE);
    });
    expect(client.subscribes).toHaveLength(1);

    state.armChats = [armRow(CHAT.chatId)];
    view.rerender(<Tree witness={witness} />);
    expect(client.subscribes).toHaveLength(2);

    readings.length = 0;
    act(() => {
      client.drivable[1]?.emit(servingFrame(LIVE), null);
    });

    expect(client.subscribes).toHaveLength(2);
    const latest = new Map(readings.map((r) => [r.holder, r]));
    expect([...latest.keys()].sort()).toEqual(["a", "b"]);
    for (const reading of latest.values()) {
      expect(reading.settled).toBe(true);
      expect(reading.serving).toEqual(LIVE);
    }
    witness.dispose();
  });

  it("does not open again from the same publication when the recovery after a pre-publication close is refused", () => {
    const { client, witness, view } = setup();

    act(() => {
      client.drivable[0]?.closeWith(NOT_VISIBLE);
    });
    expect(client.subscribes).toHaveLength(1);

    state.armChats = [armRow(CHAT.chatId)];
    view.rerender(<Tree witness={witness} />);
    expect(client.subscribes).toHaveLength(2);

    act(() => {
      client.drivable[1]?.closeWith(NOT_VISIBLE);
    });

    expect(client.subscribes).toHaveLength(2);
    expect(readings.at(-1)?.settled).toBe(false);
    witness.dispose();
  });

  it("reopens when the row appears before the pool ends the pre-publication stream", () => {
    const { client, witness, view } = setup();
    expect(client.subscribes).toHaveLength(1);

    state.armChats = [armRow(CHAT.chatId)];
    view.rerender(<Tree witness={witness} />);
    expect(client.subscribes).toHaveLength(1);

    act(() => {
      client.drivable[0]?.closeWith(NOT_VISIBLE);
    });
    expect(client.subscribes).toHaveLength(2);

    readings.length = 0;
    act(() => {
      client.drivable[1]?.emit(servingFrame(LIVE), null);
    });

    const latest = new Map(readings.map((r) => [r.holder, r]));
    expect([...latest.keys()].sort()).toEqual(["a", "b"]);
    for (const reading of latest.values()) {
      expect(reading.settled).toBe(true);
      expect(reading.serving).toEqual(LIVE);
    }
    witness.dispose();
  });

  it("does not reopen again when the recovery stream is also refused", () => {
    const { client, witness, view } = setup();

    state.armChats = [armRow(CHAT.chatId)];
    view.rerender(<Tree witness={witness} />);
    act(() => {
      client.drivable[0]?.closeWith(NOT_VISIBLE);
    });
    expect(client.subscribes).toHaveLength(2);

    act(() => {
      client.drivable[1]?.closeWith(NOT_VISIBLE);
    });

    expect(client.subscribes).toHaveLength(2);
    expect(readings.at(-1)?.settled).toBe(false);
    witness.dispose();
  });

  it("moves the stream's host from the pool to the chat's host when a later frame says live", () => {
    // The first render precedes every frame (unknown, read as at rest), and an
    // at-rest frame follows; the live frame after both must still move it.
    state.entry = remoteEntry(CHAT.hostId, sandboxFacts("team-1"));
    const client = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(client, null);
    const peers: string[] = [];
    function PeerProbe(): ReactNode {
      peers.push(useChatServingHostId(CHAT));
      return null;
    }
    render(
      <ChatServingWitnessContext.Provider value={witness}>
        <PeerProbe />
      </ChatServingWitnessContext.Provider>,
    );
    expect(peers.at(-1)).toBe(POOL_HOST_ID);

    act(() => {
      client.drivable[0]?.emit(
        servingFrame({
          ownerHostId: CHAT.hostId,
          state: "at-rest",
          catchingUp: null,
        }),
        null,
      );
    });
    expect(peers.at(-1)).toBe(POOL_HOST_ID);

    act(() => {
      client.drivable[0]?.emit(servingFrame(LIVE), null);
    });
    expect(peers.at(-1)).toBe(CHAT.hostId);
    witness.dispose();
  });
});

const INERT_RUNTIME: EpicRuntimeBinding = {
  port: {
    call: () => {
      throw new Error("Unexpected runtime call");
    },
  },
  command: () => {},
  awarenessOut: () => {},
  currentUser: () => {},
  detach: () => {},
  dispose: () => {},
};

const AT_REST: ChatServing = {
  ownerHostId: CHAT.hostId,
  state: "at-rest",
  catchingUp: null,
};

interface MachineReading {
  hostId: string;
  settled: boolean;
  eviction: ChatEvictionServing;
}

describe("a machine's chat routed by its own eviction fact", () => {
  const released: Array<() => void> = [];
  const machineReadings: MachineReading[] = [];

  function Probe(): ReactNode {
    machineReadings.push({
      hostId: useChatServingHostId(CHAT),
      settled: useChatServingSettled(CHAT),
      eviction: useChatEvictionServing(CHAT),
    });
    return null;
  }

  function mount(input: {
    readonly entry: HostDirectoryEntry;
    readonly listHostId: string;
  }) {
    state.entry = input.entry;
    state.armChats = [];
    const epic: OpenEpicStoreHandle = createOpenEpicStore({
      epicId: CHAT.epicId,
      hostId: input.listHostId,
      userId: null,
      onWakeTransport: () => {},
      runtime: INERT_RUNTIME,
      accounting: createRecordingAccountingPort().port,
    });
    handleHostIds.set(epic, input.listHostId);
    const client = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(client, null);
    render(
      <EpicSessionContext.Provider value={epic}>
        <ChatServingWitnessContext.Provider value={witness}>
          <Probe />
        </ChatServingWitnessContext.Provider>
      </EpicSessionContext.Provider>,
    );
    return {
      client,
      witness,
      evict: () =>
        act(() => {
          epic.store
            .getState()
            .applyChatRecordEvictions([{ chatId: CHAT.chatId, evicted: true }]);
        }),
      frame: (serving: ChatServing) =>
        act(() => {
          client.drivable[0]?.emit(servingFrame(serving), null);
        }),
    };
  }

  function machine(): HostDirectoryEntry {
    return remoteEntry(CHAT.hostId, null);
  }

  afterEach(() => {
    for (const release of released.splice(0)) release();
    cleanup();
    resetChatLiveMovesForTests();
    state.entry = null;
    machineReadings.length = 0;
  });

  it("moves an evicted chat to the pool once the witness reads it at rest, and waits for the first state", () => {
    const { client, witness, evict, frame } = mount({
      entry: machine(),
      listHostId: CHAT.hostId,
    });
    evict();
    expect(client.subscribes).toHaveLength(1);
    expect(machineReadings.at(-1)?.settled).toBe(false);

    frame(AT_REST);

    expect(machineReadings.at(-1)).toMatchObject({
      hostId: POOL_HOST_ID,
      settled: true,
      eviction: { served: true, held: true },
    });
    witness.dispose();
  });

  it("never asks the witness about a chat its machine has not evicted", () => {
    const { client, witness } = mount({
      entry: machine(),
      listHostId: CHAT.hostId,
    });

    expect(client.subscribes).toHaveLength(0);
    expect(machineReadings.at(-1)).toMatchObject({
      hostId: CHAT.hostId,
      settled: true,
      eviction: { served: false, held: false },
    });
    witness.dispose();
  });

  it("keeps a cross-host chat on its machine, settled, while the witness knows nothing, and moves it to the pool at rest", () => {
    const { witness, frame } = mount({
      entry: machine(),
      listHostId: "host-listing",
    });
    expect(machineReadings.at(-1)).toMatchObject({
      hostId: CHAT.hostId,
      settled: true,
    });

    frame(AT_REST);

    expect(machineReadings.at(-1)?.hostId).toBe(POOL_HOST_ID);
    witness.dispose();
  });

  it("serves a held chat from its own host, counts holders, and returns it to the pool when the last one lets go", () => {
    const { witness, evict, frame } = mount({
      entry: machine(),
      listHostId: CHAT.hostId,
    });
    evict();
    frame(AT_REST);
    expect(machineReadings.at(-1)?.hostId).toBe(POOL_HOST_ID);

    let releaseFirst = () => {};
    let releaseSecond = () => {};
    act(() => {
      releaseFirst = holdChatOnItsHost(CHAT);
      releaseSecond = holdChatOnItsHost(CHAT);
    });
    released.push(releaseFirst, releaseSecond);
    expect(machineReadings.at(-1)).toMatchObject({
      hostId: CHAT.hostId,
      eviction: { served: false, held: true },
    });

    act(() => releaseFirst());
    expect(machineReadings.at(-1)?.hostId).toBe(CHAT.hostId);

    act(() => releaseSecond());
    expect(machineReadings.at(-1)).toMatchObject({
      hostId: POOL_HOST_ID,
      eviction: { served: true, held: true },
    });
    witness.dispose();
  });

  it("never asks about a personal sandbox's chat, even one the list calls evicted", () => {
    const { client, witness, evict } = mount({
      entry: remoteEntry(CHAT.hostId, personalSandboxEntry.sandbox),
      listHostId: CHAT.hostId,
    });
    evict();

    expect(client.subscribes).toHaveLength(0);
    expect(machineReadings.at(-1)?.hostId).toBe(CHAT.hostId);
    witness.dispose();
  });

  it("leaves a team sandbox's chat to its own witness and ignores a hold", () => {
    const { witness, frame } = mount({
      entry: remoteEntry(CHAT.hostId, teamSandboxEntry.sandbox),
      listHostId: CHAT.hostId,
    });
    frame(AT_REST);
    act(() => {
      released.push(holdChatOnItsHost(CHAT));
    });

    expect(machineReadings.at(-1)).toMatchObject({
      hostId: POOL_HOST_ID,
      eviction: { served: false, held: false },
    });
    witness.dispose();
  });

  function teamSandbox(state: "awake" | "suspended"): HostDirectoryEntry {
    return remoteEntry(CHAT.hostId, { ...sandboxFacts("team-1"), state });
  }

  it.each<{
    readonly host: string;
    readonly entry: HostDirectoryEntry;
    readonly listHostId: string;
    readonly catchingUp: "transfer" | "indexing";
    readonly servedBy: string;
  }>([
    {
      host: "a computer it moved to",
      entry: machine(),
      listHostId: "host-listing",
      catchingUp: "transfer",
      servedBy: CHAT.hostId,
    },
    {
      host: "an awake team sandbox",
      entry: teamSandbox("awake"),
      listHostId: CHAT.hostId,
      catchingUp: "transfer",
      servedBy: CHAT.hostId,
    },
    {
      host: "a sleeping team sandbox",
      entry: teamSandbox("suspended"),
      listHostId: CHAT.hostId,
      catchingUp: "transfer",
      servedBy: POOL_HOST_ID,
    },
    {
      host: "a computer that cannot be dialed",
      entry: { ...machine(), transportDialability: "not-dialable" },
      listHostId: "host-listing",
      catchingUp: "transfer",
      servedBy: POOL_HOST_ID,
    },
    {
      host: "a computer that is indexing",
      entry: machine(),
      listHostId: "host-listing",
      catchingUp: "indexing",
      servedBy: POOL_HOST_ID,
    },
  ])(
    "serves $host from $servedBy while its chat catches up ($catchingUp)",
    ({ entry, listHostId, catchingUp, servedBy }) => {
      const { witness, frame } = mount({ entry, listHostId });

      frame({ ownerHostId: CHAT.hostId, state: "catching-up", catchingUp });

      expect(machineReadings.at(-1)).toMatchObject({
        hostId: servedBy,
        settled: true,
      });
      witness.dispose();
    },
  );

  it("serves a chat moving live from its destination, before any state and over an at-rest one, until the move fails", () => {
    const { witness, evict, frame } = mount({
      entry: machine(),
      listHostId: CHAT.hostId,
    });
    evict();
    const move = {
      epicId: CHAT.epicId,
      chatId: CHAT.chatId,
      sourceHostId: "host-source",
      targetHostId: CHAT.hostId,
      targetLabel: null,
    };

    act(() => {
      beginChatLiveMove({
        ...move,
        carriedMessages: null,
        carriedTranscriptWindow: null,
        retry: null,
      });
    });
    expect(machineReadings.at(-1)).toMatchObject({
      hostId: CHAT.hostId,
      settled: true,
    });
    frame(AT_REST);
    expect(machineReadings.at(-1)?.hostId).toBe(CHAT.hostId);

    act(() => {
      failChatLiveMove({ ...move, errorMessage: "Refused.", retry: null });
    });
    expect(machineReadings.at(-1)?.hostId).toBe(POOL_HOST_ID);
    witness.dispose();
  });
});

describe("the peer a click's open decision reads", () => {
  const released: Array<() => void> = [];

  const TEAM = remoteEntry(CHAT.hostId, sandboxFacts("team-1"));
  const MACHINE = remoteEntry(CHAT.hostId, null);
  const PERSONAL = remoteEntry(CHAT.hostId, personalSandboxEntry.sandbox);

  function openEpic(): OpenEpicStoreHandle {
    return createOpenEpicStore({
      epicId: CHAT.epicId,
      hostId: CHAT.hostId,
      userId: null,
      onWakeTransport: () => {},
      runtime: INERT_RUNTIME,
      accounting: createRecordingAccountingPort().port,
    });
  }

  function evict(epic: OpenEpicStoreHandle, evicted: boolean): void {
    act(() => {
      epic.store
        .getState()
        .applyChatRecordEvictions([{ chatId: CHAT.chatId, evicted }]);
    });
  }

  interface FactsFixture {
    readonly readFacts: () => ChatServingFacts;
    readonly subscribeFacts: (listener: () => void) => () => void;
    readonly change: (next: ChatServingFacts) => void;
    readonly listening: () => number;
  }

  /** The facts a click reads, which a test changes and announces. */
  function factsOf(initial: ChatServingFacts): FactsFixture {
    let facts = initial;
    const listeners = new Set<() => void>();
    return {
      readFacts: (): ChatServingFacts => facts,
      subscribeFacts: (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      change: (next: ChatServingFacts): void => {
        facts = next;
        for (const listener of [...listeners]) listener();
      },
      listening: (): number => listeners.size,
    };
  }

  function setup() {
    const client = new StatusDrivableClient(true);
    const witness = new PoolChatServingWitness();
    witness.setStreamClient(client, null);
    return { client, witness };
  }

  /** A frame on the newest stream the witness opened. */
  function frame(client: StatusDrivableClient, serving: ChatServing): void {
    act(() => {
      client.drivable.at(-1)?.emit(servingFrame(serving), null);
    });
  }

  /** What a read answers once it has, and whether it has. */
  function track(read: Promise<ChatServingForOpen>) {
    const outcome: { answered: boolean; value: ChatServingForOpen | null } = {
      answered: false,
      value: null,
    };
    const done = read.then((value) => {
      outcome.answered = true;
      outcome.value = value;
    });
    return { outcome, done };
  }

  /**
   * A checkpoint on a fake clock: whatever a read could settle on its own has
   * done so by the time it returns, so a read still pending after it is
   * pending because it waits.
   */
  async function pendingWindow(): Promise<void> {
    vi.useFakeTimers();
    try {
      await vi.advanceTimersByTimeAsync(50);
    } finally {
      vi.useRealTimers();
    }
  }

  /** A decision already made: the chat is let go as soon as it is read. */
  const DECIDED: AbortSignal = AbortSignal.abort();

  function readRetaining(input: {
    readonly witness: PoolChatServingWitness | null;
    readonly facts: FactsFixture;
    readonly signal: AbortSignal;
    readonly retainUntil: AbortSignal;
  }): Promise<ChatServingForOpen> {
    return readChatServingForOpen({
      chat: CHAT,
      witness: input.witness,
      readFacts: input.facts.readFacts,
      subscribeFacts: input.facts.subscribeFacts,
      signal: input.signal,
      retainUntil: input.retainUntil,
    });
  }

  function read(input: {
    readonly witness: PoolChatServingWitness | null;
    readonly facts: FactsFixture;
    readonly signal: AbortSignal;
  }): Promise<ChatServingForOpen> {
    return readRetaining({ ...input, retainUntil: DECIDED });
  }

  const noList: ChatServingFacts = {
    chatHost: null,
    listedStore: null,
    listHostId: null,
  };
  const team = (): ChatServingFacts => ({ ...noList, chatHost: TEAM });

  afterEach(() => {
    for (const release of released.splice(0)) release();
  });

  it("is the chat's own host, asking the witness nothing, for a chat the witness is not asked about", async () => {
    const { client, witness } = setup();

    await expect(
      read({
        witness,
        facts: factsOf({ ...noList, chatHost: MACHINE }),
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ kind: "served", hostId: CHAT.hostId });
    await expect(
      read({
        witness,
        facts: factsOf({ ...noList, chatHost: PERSONAL }),
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ kind: "served", hostId: CHAT.hostId });
    await expect(
      read({
        witness: null,
        facts: factsOf(team()),
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ kind: "served", hostId: CHAT.hostId });

    expect(client.subscribes).toHaveLength(0);
    witness.dispose();
  });

  it("waits for a team sandbox's first state while retaining the chat, then reads that peer and lets go", async () => {
    const { client, witness } = setup();
    const facts = factsOf(team());
    const { outcome, done } = track(
      read({ witness, facts, signal: new AbortController().signal }),
    );
    await pendingWindow();

    expect(client.subscribes).toHaveLength(1);
    expect(outcome.answered).toBe(false);
    expect(facts.listening()).toBe(1);

    frame(client, AT_REST);
    await done;

    expect(outcome.value).toEqual({ kind: "served", hostId: POOL_HOST_ID });
    expect(client.drivable[0]?.closed).toBe(true);
    expect(facts.listening()).toBe(0);
    witness.dispose();
  });

  it("answers a click on a chat moving live from its destination at once, with no state yet", async () => {
    const { witness } = setup();
    beginChatLiveMove({
      epicId: CHAT.epicId,
      chatId: CHAT.chatId,
      sourceHostId: "host-source",
      targetHostId: CHAT.hostId,
      targetLabel: null,
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: null,
    });
    released.push(resetChatLiveMovesForTests);

    await expect(
      read({
        witness,
        facts: factsOf(team()),
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ kind: "served", hostId: CHAT.hostId });
    witness.dispose();
  });

  it("reads the chat's own host once the state says live", async () => {
    const { client, witness } = setup();
    const pending = read({
      witness,
      facts: factsOf(team()),
      signal: new AbortController().signal,
    });

    frame(client, LIVE);

    await expect(pending).resolves.toEqual({
      kind: "served",
      hostId: CHAT.hostId,
    });
    expect(client.drivable[0]?.closed).toBe(true);
    witness.dispose();
  });

  it("answers at once from a state the witness already holds, leaving the other holder's stream open", async () => {
    const { client, witness } = setup();
    released.push(witness.retain(CHAT));
    frame(client, AT_REST);

    await expect(
      read({
        witness,
        facts: factsOf(team()),
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ kind: "served", hostId: POOL_HOST_ID });

    expect(client.drivable[0]?.closed).toBe(false);
    witness.dispose();
  });

  it("answers aborted, and lets go, when the click is aborted while it waits", async () => {
    const { client, witness } = setup();
    const abort = new AbortController();
    const facts = factsOf(team());
    const { outcome, done } = track(
      read({ witness, facts, signal: abort.signal }),
    );
    await Promise.resolve();
    expect(client.drivable[0]?.closed).toBe(false);

    abort.abort();
    await done;

    expect(outcome.value).toEqual({ kind: "aborted" });
    expect(client.drivable[0]?.closed).toBe(true);
    expect(facts.listening()).toBe(0);
    witness.dispose();
  });

  it("answers aborted, retaining nothing, for a click already aborted", async () => {
    const { client, witness } = setup();
    const abort = new AbortController();
    abort.abort();

    await expect(
      read({ witness, facts: factsOf(team()), signal: abort.signal }),
    ).resolves.toEqual({ kind: "aborted" });

    expect(client.subscribes).toHaveLength(0);
    witness.dispose();
  });

  it("answers unserved, and lets go, when the pool ends the stream before any state", async () => {
    const { client, witness } = setup();
    const facts = factsOf(team());
    const { outcome, done } = track(
      read({ witness, facts, signal: new AbortController().signal }),
    );
    await pendingWindow();
    expect(outcome.answered).toBe(false);
    expect(facts.listening()).toBe(1);

    act(() => {
      client.drivable[0]?.closeWith(NOT_VISIBLE);
    });
    await done;

    expect(outcome.value).toEqual({ kind: "unserved" });
    expect(facts.listening()).toBe(0);
    witness.dispose();
  });

  it("keeps waiting when the stream ends before any state but the chat's publication reopens it", async () => {
    const { client, witness } = setup();
    const facts = factsOf(team());
    const { outcome, done } = track(
      read({ witness, facts, signal: new AbortController().signal }),
    );
    await pendingWindow();
    expect(facts.listening()).toBe(1);
    witness.reopen(CHAT);

    act(() => {
      client.drivable[0]?.closeWith(NOT_VISIBLE);
    });

    expect(client.subscribes).toHaveLength(2);
    expect(outcome.answered).toBe(false);
    frame(client, LIVE);
    await done;
    expect(outcome.value).toEqual({ kind: "served", hostId: CHAT.hostId });
    witness.dispose();
  });

  it("waits for an evicted chat's first state and reads the pool when it is at rest", async () => {
    const { client, witness } = setup();
    const epic = openEpic();
    evict(epic, true);
    const facts = factsOf({
      chatHost: MACHINE,
      listedStore: epic.store,
      listHostId: CHAT.hostId,
    });
    const { outcome, done } = track(
      read({ witness, facts, signal: new AbortController().signal }),
    );
    await pendingWindow();
    expect(outcome.answered).toBe(false);
    expect(facts.listening()).toBe(1);

    frame(client, AT_REST);
    await done;

    expect(outcome.value).toEqual({ kind: "served", hostId: POOL_HOST_ID });
    witness.dispose();
    epic.dispose();
  });

  it("reads an evicted chat its host brought back as served by that host, without waiting", async () => {
    const { client, witness } = setup();
    const epic = openEpic();
    evict(epic, true);
    act(() => {
      released.push(holdChatOnItsHost(CHAT));
    });

    await expect(
      read({
        witness,
        facts: factsOf({
          chatHost: MACHINE,
          listedStore: epic.store,
          listHostId: CHAT.hostId,
        }),
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ kind: "served", hostId: CHAT.hostId });

    expect(client.drivable.every((session) => session.closed)).toBe(true);
    witness.dispose();
    epic.dispose();
  });

  it("keeps a cross-host chat on its machine without waiting while the witness knows nothing, and reads the pool at rest", async () => {
    const { client, witness } = setup();
    const epic = openEpic();
    const facts = factsOf({
      chatHost: MACHINE,
      listedStore: epic.store,
      listHostId: "host-listing",
    });

    await expect(
      read({ witness, facts, signal: new AbortController().signal }),
    ).resolves.toEqual({ kind: "served", hostId: CHAT.hostId });
    expect(client.drivable.every((session) => session.closed)).toBe(true);

    released.push(witness.retain(CHAT));
    frame(client, AT_REST);
    await expect(
      read({ witness, facts, signal: new AbortController().signal }),
    ).resolves.toEqual({ kind: "served", hostId: POOL_HOST_ID });
    witness.dispose();
    epic.dispose();
  });

  describe("while it waits, with the facts that decide it changing", () => {
    it("answers an evicted chat that leaves the evicted set from its own host at once, never having heard a state", async () => {
      const { client, witness } = setup();
      const epic = openEpic();
      evict(epic, true);
      const facts = factsOf({
        chatHost: MACHINE,
        listedStore: epic.store,
        listHostId: CHAT.hostId,
      });
      const { outcome, done } = track(
        read({ witness, facts, signal: new AbortController().signal }),
      );
      await pendingWindow();
      expect(outcome.answered).toBe(false);
      expect(facts.listening()).toBe(1);

      evict(epic, false);
      facts.change(facts.readFacts());
      await done;

      expect(outcome.value).toEqual({ kind: "served", hostId: CHAT.hostId });
      expect(client.drivable[0]?.closed).toBe(true);
      expect(facts.listening()).toBe(0);
      witness.dispose();
      epic.dispose();
    });

    it("answers from its own host once the chat's host stops being a team sandbox", async () => {
      const { client, witness } = setup();
      const facts = factsOf(team());
      const { outcome, done } = track(
        read({ witness, facts, signal: new AbortController().signal }),
      );
      await Promise.resolve();

      facts.change({ ...noList, chatHost: PERSONAL });
      await done;

      expect(outcome.value).toEqual({ kind: "served", hostId: CHAT.hostId });
      expect(client.drivable[0]?.closed).toBe(true);
      witness.dispose();
    });

    it("stops waiting once the chat's host is no longer in the directory", async () => {
      const { witness } = setup();
      const facts = factsOf(team());
      const { outcome, done } = track(
        read({ witness, facts, signal: new AbortController().signal }),
      );
      await Promise.resolve();

      facts.change(noList);
      await done;

      expect(outcome.value).toEqual({ kind: "served", hostId: CHAT.hostId });
      witness.dispose();
    });

    it("answers a machine's chat the open task's host stops serving as cross-host: on its machine, without a state", async () => {
      const { client, witness } = setup();
      const epic = openEpic();
      evict(epic, true);
      const facts = factsOf({
        chatHost: MACHINE,
        listedStore: epic.store,
        listHostId: CHAT.hostId,
      });
      const { outcome, done } = track(
        read({ witness, facts, signal: new AbortController().signal }),
      );
      await Promise.resolve();

      facts.change({
        chatHost: MACHINE,
        listedStore: epic.store,
        listHostId: "host-listing",
      });
      await done;

      expect(outcome.value).toEqual({ kind: "served", hostId: CHAT.hostId });
      expect(client.drivable[0]?.closed).toBe(true);
      witness.dispose();
      epic.dispose();
    });

    it("keeps waiting when the facts change without changing what is asked", async () => {
      const { client, witness } = setup();
      const facts = factsOf(team());
      const { outcome, done } = track(
        read({ witness, facts, signal: new AbortController().signal }),
      );
      await Promise.resolve();

      facts.change(team());
      await pendingWindow();

      expect(facts.listening()).toBeGreaterThan(0);
      expect(outcome.answered).toBe(false);
      expect(client.drivable[0]?.closed).toBe(false);
      frame(client, AT_REST);
      await done;
      expect(outcome.value).toEqual({ kind: "served", hostId: POOL_HOST_ID });
      witness.dispose();
    });
  });

  describe("while the chat is kept until the open is decided", () => {
    it("keeps the chat retained after it answers, with no fact still listened to, and lets go when the decision is made", async () => {
      const { client, witness } = setup();
      const facts = factsOf(team());
      const decided = new AbortController();
      const { outcome, done } = track(
        readRetaining({
          witness,
          facts,
          signal: new AbortController().signal,
          retainUntil: decided.signal,
        }),
      );
      await Promise.resolve();

      frame(client, AT_REST);
      await done;

      expect(outcome.value).toEqual({ kind: "served", hostId: POOL_HOST_ID });
      expect(facts.listening()).toBe(0);
      expect(client.drivable[0]?.closed).toBe(false);

      decided.abort();

      expect(client.drivable[0]?.closed).toBe(true);
      witness.dispose();
    });

    it("reads the state as it is on a later read, not the state it was first answered with", async () => {
      const { client, witness } = setup();
      const decided = new AbortController();
      const first = readRetaining({
        witness,
        facts: factsOf(team()),
        signal: new AbortController().signal,
        retainUntil: decided.signal,
      });
      frame(client, AT_REST);
      await expect(first).resolves.toEqual({
        kind: "served",
        hostId: POOL_HOST_ID,
      });

      frame(client, LIVE);
      const second = await readRetaining({
        witness,
        facts: factsOf(team()),
        signal: new AbortController().signal,
        retainUntil: decided.signal,
      });

      expect(second).toEqual({ kind: "served", hostId: CHAT.hostId });
      expect(client.drivable).toHaveLength(1);
      decided.abort();
      expect(client.drivable[0]?.closed).toBe(true);
      witness.dispose();
    });

    it("lets go of the chat only when the decision is made, also when the click is aborted while it waits", async () => {
      const { client, witness } = setup();
      const click = new AbortController();
      const decided = new AbortController();
      const { outcome, done } = track(
        readRetaining({
          witness,
          facts: factsOf(team()),
          signal: click.signal,
          retainUntil: decided.signal,
        }),
      );
      await Promise.resolve();

      click.abort();
      await done;

      expect(outcome.value).toEqual({ kind: "aborted" });
      expect(client.drivable[0]?.closed).toBe(false);
      decided.abort();
      expect(client.drivable[0]?.closed).toBe(true);
      witness.dispose();
    });

    it("lets go of the chat when the decision is made, after the pool ended its stream before any state", async () => {
      const { client, witness } = setup();
      const decided = new AbortController();
      const { outcome, done } = track(
        readRetaining({
          witness,
          facts: factsOf(team()),
          signal: new AbortController().signal,
          retainUntil: decided.signal,
        }),
      );
      await Promise.resolve();

      act(() => {
        client.drivable[0]?.closeWith(NOT_VISIBLE);
      });
      await done;

      expect(outcome.value).toEqual({ kind: "unserved" });
      expect(witness.endedUnservedFor(CHAT)).toBe(true);
      expect(() => {
        decided.abort();
      }).not.toThrow();
      expect(witness.endedUnservedFor(CHAT)).toBe(false);
      witness.dispose();
    });

    it("retains nothing for a chat it is not asked about, or for a click already aborted", async () => {
      const { client, witness } = setup();
      const decided = new AbortController();
      const aborted = new AbortController();
      aborted.abort();

      await expect(
        readRetaining({
          witness,
          facts: factsOf({ ...noList, chatHost: PERSONAL }),
          signal: new AbortController().signal,
          retainUntil: decided.signal,
        }),
      ).resolves.toEqual({ kind: "served", hostId: CHAT.hostId });
      await expect(
        readRetaining({
          witness,
          facts: factsOf(team()),
          signal: aborted.signal,
          retainUntil: decided.signal,
        }),
      ).resolves.toEqual({ kind: "aborted" });

      expect(client.subscribes).toHaveLength(0);
      decided.abort();
      witness.dispose();
    });
  });
});
