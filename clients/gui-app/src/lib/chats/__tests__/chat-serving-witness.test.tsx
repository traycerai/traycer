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
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  poolEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import { queryClient } from "@/lib/query-client";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import {
  noteKnownChatTileOwnersChanged,
  readShownChatTileOwnerWith,
} from "@/lib/chats/known-chat-tile-owner";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";
import {
  ChatServingWitnessContext,
  readChatDropped,
  useChatServing,
  useDroppedChat,
  type DroppedChat,
  type DroppedChatFacts,
} from "@/lib/chats/chat-serving-witness";
import { holdChatOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import {
  readChatPeerState,
  useChatPeer,
  type ChatPeerState,
} from "@/lib/chats/chat-peer-state";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  CHAT_HOST_KINDS,
  chatHostEntry,
  directoryOf,
  publishChatHostLease,
  type ChatHostKind,
} from "@/lib/chats/test-support/chat-hosts";
import {
  evictFromList,
  openListedEpic,
} from "@/lib/chats/test-support/listed-epic";
import {
  beginChatLiveMove,
  failChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const CHAT: ChatServingKey = {
  hostId: "host-sandbox",
  epicId: "epic-1",
  chatId: "chat-1",
};

const state = vi.hoisted(
  (): {
    entry: HostDirectoryEntry | null;
    armChats: readonly CloudChatSummary[];
    sessionHostIds: Set<string>;
    directory: HostDirectoryService | null;
  } => ({
    entry: null,
    armChats: [],
    sessionHostIds: new Set(),
    directory: null,
  }),
);

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    state.directory === null ? null : { directory: state.directory },
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote")
    >()),
    hasReadyRemoteSession: (hostId: string) => state.sessionHostIds.has(hostId),
  }),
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
  readTaskEnvironmentArmChats: () => state.armChats,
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

/** The cloud's list of the task, holding a row of the chat for each owner. */
function listOwners(ownerUserIds: readonly string[]): void {
  act(() => {
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId: CHAT.hostId,
        viewerUserId: "viewer-1",
        taskId: CHAT.epicId,
      }),
      {
        chats: ownerUserIds.map((ownerUserId) => ({
          ...armRow(CHAT.chatId),
          identity: {
            taskId: CHAT.epicId,
            chatId: CHAT.chatId,
            ownerUserId,
          },
          isOwnedByViewer: ownerUserId === "viewer-1",
        })),
      },
    );
  });
}

/** A chat tab at the chat's id, on `hostId`, that names `ownerUserId`. */
function askedTab(
  instanceId: string,
  hostId: string,
  ownerUserId: string | undefined,
) {
  return {
    id: CHAT.chatId,
    instanceId,
    type: "chat" as const,
    name: "Agent",
    hostId,
    ...(ownerUserId === undefined ? {} : { ownerUserId }),
  };
}

interface Reading {
  readonly holder: string;
  readonly serving: ChatServing | null;
}

/** Every render of every holder, in order. */
const readings: Reading[] = [];

function Holder({ name }: { readonly name: string }): ReactNode {
  const serving = useChatServing(CHAT);
  readings.push({ holder: name, serving });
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
      expect(reading.serving).toEqual(LIVE);
    }
    expect(client.subscribes).toHaveLength(1);
    expect(client.drivable[0]?.closed).toBe(false);
    witness.dispose();
  });

  it("reopens once when the row appears after the pool ended the stream, and every holder reads the new frame", () => {
    const { client, witness, view } = setup();
    expect(client.subscribes).toHaveLength(1);
    expect(readings.at(-1)?.serving).toBeNull();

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
    expect(readings.at(-1)?.serving).toBeNull();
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
    expect(readings.at(-1)?.serving).toBeNull();
    witness.dispose();
  });
});

const AT_REST: ChatServing = {
  ownerHostId: CHAT.hostId,
  state: "at-rest",
  catchingUp: null,
};

const LISTING_HOST_ID = "host-listing";

function machine(): HostDirectoryEntry {
  return remoteEntry(CHAT.hostId, null);
}

function teamSandbox(sandboxState: "awake" | "suspended"): HostDirectoryEntry {
  return remoteEntry(CHAT.hostId, {
    ...sandboxFacts("team-1"),
    state: sandboxState,
  });
}

function openEpic(listHostId: string): OpenEpicStoreHandle {
  return openListedEpic(CHAT.epicId, listHostId);
}

function evict(epic: OpenEpicStoreHandle): void {
  evictFromList(epic, CHAT.chatId);
}

interface ConnectedWitness {
  readonly client: StatusDrivableClient;
  readonly witness: PoolChatServingWitness;
  /** A frame on the newest stream the witness opened. */
  readonly frame: (serving: ChatServing) => void;
}

function connectedWitness(): ConnectedWitness {
  const client = new StatusDrivableClient(true);
  const witness = new PoolChatServingWitness();
  witness.setStreamClient(client, null);
  return {
    client,
    witness,
    frame: (serving: ChatServing) =>
      act(() => {
        client.drivable.at(-1)?.emit(servingFrame(serving), null);
      }),
  };
}

const MOVE_HERE = {
  epicId: CHAT.epicId,
  chatId: CHAT.chatId,
  sourceHostId: "host-source",
  targetHostId: CHAT.hostId,
  targetLabel: null,
};

function beginMoveHere(): void {
  act(() => {
    beginChatLiveMove({
      ...MOVE_HERE,
      ownerUserId: "viewer-1",
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: null,
    });
  });
}

describe("whether a chat's host dropped it", () => {
  const released: Array<() => void> = [];
  const droppedReadings: DroppedChat[] = [];

  function Probe(): ReactNode {
    droppedReadings.push(useDroppedChat(CHAT, null));
    return null;
  }

  function mount(entry: HostDirectoryEntry, listHostId: string) {
    state.entry = entry;
    const epic = openEpic(listHostId);
    const connected = connectedWitness();
    const tree = (listed: OpenEpicStoreHandle) => (
      <EpicSessionContext.Provider value={listed}>
        <ChatServingWitnessContext.Provider value={connected.witness}>
          <Probe />
        </ChatServingWitnessContext.Provider>
      </EpicSessionContext.Provider>
    );
    const view = render(tree(epic));
    return {
      ...connected,
      epic,
      /** Another host takes over the task's list. */
      takeOver: (next: OpenEpicStoreHandle) => view.rerender(tree(next)),
    };
  }

  const latest = (): DroppedChat | undefined => droppedReadings.at(-1);
  const DROPPED: DroppedChat = { dropped: true, held: true };
  const THERE: DroppedChat = { dropped: false, held: false };

  afterEach(() => {
    for (const release of released.splice(0)) release();
    cleanup();
    resetChatLiveMovesForTests();
    queryClient.clear();
    state.entry = null;
    state.armChats = [];
    droppedReadings.length = 0;
  });

  it.each(CHAT_HOST_KINDS)(
    "drops the chat of %s as its list says so, waiting for no server state",
    (kind) => {
      const { client, witness, epic } = mount(
        chatHostEntry(kind, CHAT.hostId, true),
        CHAT.hostId,
      );
      expect(latest()).toEqual(THERE);
      expect(client.subscribes).toHaveLength(0);

      evict(epic);

      expect(client.subscribes).toHaveLength(1);
      expect(latest()).toEqual(DROPPED);
      witness.dispose();
    },
  );

  it("asks about a chat another host lists, and never calls it dropped from the server's word", () => {
    const { client, witness, frame } = mount(machine(), LISTING_HOST_ID);
    expect(client.subscribes).toHaveLength(1);

    frame(AT_REST);

    expect(latest()).toEqual(THERE);
    witness.dispose();
  });

  it("is overruled by the server saying the chat is live on its host", () => {
    const { witness, epic, frame } = mount(machine(), CHAT.hostId);
    evict(epic);
    frame(AT_REST);
    expect(latest()).toEqual(DROPPED);

    frame(LIVE);

    expect(latest()).toEqual(THERE);
    witness.dispose();
  });

  it("is not dropped while anyone holds the chat on its host, and is again once the last one lets go", () => {
    const { witness, epic } = mount(machine(), CHAT.hostId);
    evict(epic);
    let releaseFirst = () => {};
    let releaseSecond = () => {};
    act(() => {
      releaseFirst = holdChatOnItsHost(CHAT);
      releaseSecond = holdChatOnItsHost(CHAT);
    });
    released.push(releaseFirst, releaseSecond);
    expect(latest()).toEqual({ dropped: false, held: true });

    act(() => releaseFirst());
    expect(latest()).toEqual({ dropped: false, held: true });

    act(() => releaseSecond());
    expect(latest()).toEqual(DROPPED);
    witness.dispose();
  });

  it.each<{
    readonly host: string;
    readonly entry: HostDirectoryEntry;
    readonly catchingUp: "transfer" | "indexing";
    readonly reading: DroppedChat;
  }>([
    {
      host: "a computer",
      entry: machine(),
      catchingUp: "transfer",
      reading: THERE,
    },
    {
      host: "an awake team sandbox",
      entry: teamSandbox("awake"),
      catchingUp: "transfer",
      reading: THERE,
    },
    {
      host: "a sleeping team sandbox",
      entry: teamSandbox("suspended"),
      catchingUp: "transfer",
      reading: DROPPED,
    },
    {
      host: "a computer that cannot be dialed",
      entry: { ...machine(), transportDialability: "not-dialable" },
      catchingUp: "transfer",
      reading: DROPPED,
    },
    {
      host: "a computer",
      entry: machine(),
      catchingUp: "indexing",
      reading: DROPPED,
    },
  ])(
    "reads a listed chat of $host as $reading.dropped dropped while it catches up ($catchingUp)",
    ({ entry, catchingUp, reading }) => {
      const { witness, epic, frame } = mount(entry, CHAT.hostId);
      evict(epic);

      frame({ ownerHostId: CHAT.hostId, state: "catching-up", catchingUp });

      expect(latest()).toEqual(reading);
      witness.dispose();
    },
  );

  it("is not dropped while a live move brings the chat here, until the move fails", () => {
    const { witness, epic, frame } = mount(machine(), CHAT.hostId);
    evict(epic);

    beginMoveHere();
    expect(latest()).toEqual({ dropped: false, held: true });
    frame(AT_REST);
    expect(latest()).toEqual({ dropped: false, held: true });

    act(() => {
      failChatLiveMove({
        ...MOVE_HERE,
        ownerUserId: "viewer-1",
        errorMessage: "Refused.",
        retry: null,
      });
    });
    expect(latest()).toEqual(DROPPED);
    witness.dispose();
  });

  it.each([
    { said: "dropped", evicted: true, reading: DROPPED },
    { said: "not dropped", evicted: false, reading: THERE },
  ])(
    "keeps the last word of the chat's own host, $said, once another host lists the task",
    ({ evicted, reading }) => {
      const { witness, epic, takeOver } = mount(machine(), CHAT.hostId);
      if (evicted) evict(epic);
      expect(latest()).toEqual(reading);

      const other = openEpic(LISTING_HOST_ID);
      // The new host's list says the opposite of the chat's own.
      if (!evicted) evict(other);
      takeOver(other);

      expect(latest()).toEqual(reading);
      witness.dispose();
    },
  );

  it("is not overruled by the server's word once two people's chats of the id are known", () => {
    const { witness, epic, frame } = mount(machine(), CHAT.hostId);
    evict(epic);
    frame(LIVE);
    expect(latest()).toEqual(THERE);

    listOwners(["viewer-1", "viewer-2"]);

    expect(latest()).toEqual(DROPPED);
    witness.dispose();
  });

  it("is not overruled by a transfer that another computer takes", () => {
    const { witness, epic, frame } = mount(machine(), CHAT.hostId);
    evict(epic);

    frame({
      ownerHostId: "host-other",
      state: "catching-up",
      catchingUp: "transfer",
    });

    expect(latest()).toEqual(DROPPED);
    witness.dispose();
  });

  it("is dropped for another person's tab while the viewer's move brings the viewer's chat here", () => {
    state.entry = machine();
    const epic = openEpic(CHAT.hostId);
    const { witness } = connectedWitness();
    const readings = new Map<string, DroppedChat>();
    function AskingTab(props: {
      readonly name: string;
      readonly ownerUserId: string | null;
    }): ReactNode {
      readings.set(
        props.name,
        useDroppedChat(
          CHAT,
          props.ownerUserId === null
            ? null
            : {
                epicId: CHAT.epicId,
                chatId: CHAT.chatId,
                hostId: CHAT.hostId,
                instanceId: `inst-${props.name}`,
                ownerUserId: props.ownerUserId,
              },
        ),
      );
      return null;
    }
    render(
      <EpicSessionContext.Provider value={epic}>
        <ChatServingWitnessContext.Provider value={witness}>
          <AskingTab name="theirs" ownerUserId="viewer-2" />
          <AskingTab name="mine" ownerUserId="viewer-1" />
          <AskingTab name="none" ownerUserId={null} />
        </ChatServingWitnessContext.Provider>
      </EpicSessionContext.Provider>,
    );
    evict(epic);

    beginMoveHere();

    const arriving: DroppedChat = { dropped: false, held: true };
    expect(Object.fromEntries(readings)).toEqual({
      theirs: DROPPED,
      mine: arriving,
      none: arriving,
    });
    witness.dispose();
  });
});

describe("what a click reads of a dropped chat", () => {
  const released: Array<() => void> = [];

  afterEach(() => {
    for (const release of released.splice(0)) release();
    resetChatLiveMovesForTests();
    queryClient.clear();
  });

  function listedFacts(witness: PoolChatServingWitness): DroppedChatFacts {
    const epic = openEpic(CHAT.hostId);
    evict(epic);
    return {
      chatHost: machine(),
      listedStore: epic.store,
      listHostId: CHAT.hostId,
      witness,
    };
  }

  it("is dropped for a chat its own host's list calls dropped", () => {
    const { witness } = connectedWitness();

    expect(readChatDropped(CHAT, listedFacts(witness))).toBe(true);
    witness.dispose();
  });

  it("is dropped for a chat the server says is live, once two people's chats of the id are known", () => {
    const connected = connectedWitness();
    const facts = listedFacts(connected.witness);
    released.push(connected.witness.retain(CHAT));
    connected.frame(LIVE);
    listOwners(["viewer-1", "viewer-2"]);

    expect(readChatDropped(CHAT, facts)).toBe(true);
    connected.witness.dispose();
  });

  it.each<{
    readonly name: string;
    readonly change: (
      facts: DroppedChatFacts,
      witness: ConnectedWitness,
    ) => DroppedChatFacts;
  }>([
    {
      name: "in a build with no witness",
      change: (facts) => ({ ...facts, witness: null }),
    },
    {
      name: "that another host lists",
      change: (facts) => ({ ...facts, listHostId: LISTING_HOST_ID }),
    },
    {
      name: "outside the open task",
      change: (facts) => ({ ...facts, listedStore: null }),
    },
    {
      name: "the server says is live on its host",
      change: (facts, connected) => {
        released.push(connected.witness.retain(CHAT));
        connected.frame(LIVE);
        return facts;
      },
    },
    {
      name: "held on its host",
      change: (facts) => {
        released.push(holdChatOnItsHost(CHAT));
        return facts;
      },
    },
    {
      name: "a live move is bringing to its host",
      change: (facts) => {
        beginMoveHere();
        return facts;
      },
    },
  ])("is not dropped for a chat $name", ({ change }) => {
    const connected = connectedWitness();
    const facts = change(listedFacts(connected.witness), connected);

    expect(readChatDropped(CHAT, facts)).toBe(false);
    connected.witness.dispose();
  });
});

describe("a chat's peer state, as a tile and a click read it", () => {
  const released: Array<() => void> = [];
  const peers: ChatPeerState[] = [];

  function PeerProbe(): ReactNode {
    peers.push(useChatPeer(CHAT, null).state);
    return null;
  }

  afterEach(() => {
    for (const release of released.splice(0)) release();
    cleanup();
    state.entry = null;
    state.directory = null;
    state.sessionHostIds.clear();
    peers.length = 0;
  });

  /** The chat's host running or away, as the directory and its lease say. */
  function place(kind: ChatHostKind, running: boolean): void {
    const entry = chatHostEntry(kind, CHAT.hostId, running);
    state.entry = entry;
    state.directory = directoryOf(entry);
    if (kind === "a team's sandbox" && running) {
      state.sessionHostIds.add(CHAT.hostId);
    }
    publishChatHostLease(entry, running);
  }

  const CASES: ReadonlyArray<{
    readonly when: string;
    readonly running: boolean;
    readonly evicted: boolean;
    readonly back: "no" | "live" | "held";
    readonly expected: ChatPeerState;
  }> = [
    {
      when: "its host is away",
      running: false,
      evicted: true,
      back: "no",
      expected: "offline",
    },
    {
      when: "its host runs and has it",
      running: true,
      evicted: false,
      back: "no",
      expected: "ready",
    },
    {
      when: "its host runs and dropped it",
      running: true,
      evicted: true,
      back: "no",
      expected: "dropped",
    },
    {
      when: "the server says it is live there",
      running: true,
      evicted: true,
      back: "live",
      expected: "ready",
    },
    {
      when: "its host was asked to bring it back",
      running: true,
      evicted: true,
      back: "held",
      expected: "ready",
    },
  ];

  describe.each(["a team's computer", "a team's sandbox"] as const)(
    "on %s",
    (kind) => {
      it.each(CASES)(
        "is $expected when $when",
        ({ running, evicted, back, expected }) => {
          place(kind, running);
          const epic = openEpic(CHAT.hostId);
          if (evicted) evict(epic);
          const connected = connectedWitness();
          if (back === "live") {
            released.push(connected.witness.retain(CHAT));
            connected.frame(LIVE);
          }
          if (back === "held") released.push(holdChatOnItsHost(CHAT));

          render(
            <EpicSessionContext.Provider value={epic}>
              <ChatServingWitnessContext.Provider value={connected.witness}>
                <PeerProbe />
              </ChatServingWitnessContext.Provider>
            </EpicSessionContext.Provider>,
          );

          expect(peers.at(-1)).toBe(expected);
          expect(
            readChatPeerState(CHAT, state.directory, {
              listedStore: epic.store,
              listHostId: CHAT.hostId,
              witness: connected.witness,
            }),
          ).toBe(expected);
          connected.witness.dispose();
        },
      );
    },
  );
});

describe("a chat's serving state while the window knows chats of several people under its id", () => {
  const TAB_ID = "tab-1";

  afterEach(() => {
    cleanup();
    queryClient.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    readShownChatTileOwnerWith(() => null);
    state.entry = null;
    state.armChats = [];
    readings.length = 0;
  });

  /**
   * Two holders of the chat's state, which is live on its host, in a task whose
   * canvas has a tab of the viewer's chat.
   */
  function mountLive(): Mounted {
    state.entry = machine();
    const epic = openEpic(LISTING_HOST_ID);
    const connected = connectedWitness();
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(TAB_ID, CHAT.epicId, "Task");
    canvas.openTileInTab(
      TAB_ID,
      askedTab("inst-mine", CHAT.hostId, "viewer-1"),
    );
    const tree = () => (
      <EpicSessionContext.Provider value={epic}>
        <Tree witness={connected.witness} />
      </EpicSessionContext.Provider>
    );
    const view = render(tree());
    connected.frame(LIVE);
    return {
      ...connected,
      epic,
      redraw: () => view.rerender(tree()),
    };
  }

  interface Mounted extends ConnectedWitness {
    readonly epic: OpenEpicStoreHandle;
    /** Draws the holders again, as a change of the environment rows would. */
    readonly redraw: () => void;
  }

  const latest = (): ChatServing | null | undefined => readings.at(-1)?.serving;

  function record(ownerUserId: string): ChatRecordRef {
    return {
      chatId: CHAT.chatId,
      ownerUserId,
      hostId: CHAT.hostId,
      ownerEpoch: 0,
      title: "Agent",
      publicId: null,
      pendingMove: false,
      listedHarnessId: null,
      runSettingsSummary: null,
      deltaSeq: null,
    };
  }

  function holdRecords(
    epic: OpenEpicStoreHandle,
    records: readonly ChatRecordRef[],
  ): void {
    act(() => {
      epic.store.setState({
        chatRecordRefs: {
          ...epic.store.getState().chatRecordRefs,
          byKey: Object.fromEntries(
            records.map((ref) => [`${ref.ownerUserId}-${ref.hostId}`, ref]),
          ),
        },
      });
    });
  }

  function openTile(tile: EpicCanvasTileRef): () => void {
    const before = useEpicCanvasStore.getState();
    act(() => {
      useEpicCanvasStore.getState().openTileInTab(TAB_ID, tile);
    });
    return () => {
      act(() => {
        useEpicCanvasStore.setState(before, true);
      });
    };
  }

  it.each<{
    readonly source: string;
    /** Makes a second owner known by this source; returns its end. */
    readonly add: (mounted: Mounted) => () => void;
  }>([
    {
      source: "a tab that names a second person",
      add: () => openTile(askedTab("inst-theirs", "host-other", "viewer-2")),
    },
    {
      source: "a tab that shows a second person's chat",
      add: () => {
        readShownChatTileOwnerWith((tab) =>
          tab.instanceId === "inst-shown" ? "viewer-2" : null,
        );
        const close = openTile(askedTab("inst-shown", "host-other", undefined));
        act(() => noteKnownChatTileOwnersChanged());
        return close;
      },
    },
    {
      source: "a second person's copy",
      add: () =>
        openTile(
          makePublishedChatTileRef({
            taskId: CHAT.epicId,
            chatId: CHAT.chatId,
            ownerUserId: "viewer-2",
            ownerHostId: CHAT.hostId,
            name: "Agent",
            hostId: CHAT.hostId,
          }),
        ),
    },
    {
      source: "a row of the cloud's list",
      add: () => {
        listOwners(["viewer-2"]);
        return () => listOwners([]);
      },
    },
    {
      source: "a row of a team environment",
      add: ({ redraw }) => {
        state.armChats = [
          {
            ...armRow(CHAT.chatId),
            identity: {
              taskId: CHAT.epicId,
              chatId: CHAT.chatId,
              ownerUserId: "viewer-2",
            },
          },
        ];
        redraw();
        return () => {
          state.armChats = [];
          redraw();
        };
      },
    },
    {
      source: "a record of the task",
      add: ({ epic }) => {
        holdRecords(epic, [record("viewer-2")]);
        return () => holdRecords(epic, []);
      },
    },
  ])("is not read once $source is known, and is again after", ({ add }) => {
    const mounted = mountLive();
    expect(latest()).toEqual(LIVE);

    const end = add(mounted);
    expect(latest()).toBeNull();

    end();
    expect(latest()).toEqual(LIVE);
    mounted.witness.dispose();
  });

  it("is not read once a tab already open comes to show a second person's chat", () => {
    const mounted = mountLive();
    openTile(askedTab("inst-shown", "host-other", undefined));
    expect(latest()).toEqual(LIVE);

    act(() => {
      readShownChatTileOwnerWith((tab) =>
        tab.instanceId === "inst-shown" ? "viewer-2" : null,
      );
      noteKnownChatTileOwnersChanged();
    });

    expect(latest()).toBeNull();
    mounted.witness.dispose();
  });

  it("is read while the tabs, rows and records are all one person's", () => {
    const mounted = mountLive();

    openTile(askedTab("inst-again", "host-other", "viewer-1"));
    listOwners(["viewer-1"]);
    holdRecords(mounted.epic, [record("viewer-1")]);
    state.armChats = [armRow(CHAT.chatId)];
    mounted.redraw();

    expect(latest()).toEqual(LIVE);
    mounted.witness.dispose();
  });
});
