import "./chat-tile-queue-edit-stubs";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatSandboxState } from "@/lib/sandboxes/chat-sandbox-state";
import { sessionRunSettings } from "./../renderers/clone-retry-settings";
import type { UseChatCloneOnHostSwitchArgs } from "./../renderers/use-chat-clone-on-host-switch";
import {
  legacyChatSession,
  listedCloneComputer,
} from "../renderers/__tests__/listed-clone-wire-test-support";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  bindAccountPreferences,
  boundAccountPreferences,
} from "@/lib/persist/preference-storage";
import {
  CHAT_ARTIFACT,
  chatHarness,
  QUEUED_SETTINGS,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  renderChatTileForOwner,
  renderChatTileWithSession,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

// A chat that states no kind, on a computer known to run an older Traycer,
// offers Clone beside the older-computer notice: where this app has
// reached the computer (its handshake), and where the host directory says it
// runs an older Traycer. Never for a chat that states a kind, and never beside
// another notice.

const OLDER_NOTICE =
  /^This bot is on .+, which runs an older Traycer\. Update Traycer there to use it from here\.$/;
const NEUTRAL_NOTICE = "This bot is read-only until Traycer has checked it.";
const UPDATING_NOTICE = "This bot is read-only until its update finishes.";
const UNCHECKED_NOTICE =
  "We couldn't finish checking this bot. It's read-only for now.";
const AGENT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";
const OWNER = "owner-1";
const COLLABORATOR = "collaborator-1";
/** The task's own computer when a case puts the chat on another. */
const TASK_HOST = "host-task";

/** The computers the host directory says run an older Traycer than this app. */
const directory = vi.hoisted(() => ({ older: new Set<string>() }));

vi.mock("@/lib/bots-in-tasks/older-computer-version", () => ({
  useHostReportsOlderTraycer: (hostId: string | null): boolean =>
    hostId !== null && directory.older.has(hostId),
  useHostReportsCurrentTraycer: (): boolean => false,
}));

/** The clone action this banner wires: what it was given, and what it answers. */
const cloneOffer = vi.hoisted(() => ({
  clone: (): void => undefined,
  calls: [] as unknown[],
  seen: [] as unknown[],
  cloning: false,
  unavailableOnPool: false,
  readUnavailableOnPool: false,
  real: false,
}));

vi.mock(
  "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("@/components/epic-canvas/renderers/use-chat-clone-on-host-switch")
      >();
    return {
      ...actual,
      useChatCloneOnHostSwitch: (args: UseChatCloneOnHostSwitchArgs) => {
        cloneOffer.seen.push(args);
        if (cloneOffer.real) return actual.useChatCloneOnHostSwitch(args);
        return {
          clone: () => {
            cloneOffer.calls.push(args);
          },
          cloning: cloneOffer.cloning,
          unavailableOnPool: cloneOffer.unavailableOnPool,
          readUnavailableOnPool: () => cloneOffer.readUnavailableOnPool,
        };
      },
    };
  },
);

const liveSandbox = vi.hoisted(() => ({
  state: null as ChatSandboxState | null,
  offline: false,
}));

vi.mock(
  "@/hooks/sandboxes/use-live-chat-sandbox-state",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("@/hooks/sandboxes/use-live-chat-sandbox-state")
      >();
    return {
      ...actual,
      useLiveChatSandboxState: (
        epicId: string,
        chatId: string,
        hostId: string,
        reachable: boolean,
      ) =>
        liveSandbox.state === null
          ? actual.useLiveChatSandboxState(epicId, chatId, hostId, reachable)
          : { state: liveSandbox.state, reachable: false },
    };
  },
);

vi.mock("@/hooks/agent/use-host-reachability", async (importActual) => {
  const actual =
    await importActual<typeof import("@/hooks/agent/use-host-reachability")>();
  return {
    ...actual,
    useHostReachability: (hostId: string) => {
      const real = actual.useHostReachability(hostId);
      return liveSandbox.offline && hostId === CHAT_ARTIFACT.hostId
        ? { status: "unreachable", hostLabel: "Source computer" }
        : real;
    },
  };
});

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  directory.older.clear();
  cloneOffer.calls = [];
  cloneOffer.seen = [];
  cloneOffer.cloning = false;
  cloneOffer.unavailableOnPool = false;
  cloneOffer.readUnavailableOnPool = false;
  cloneOffer.real = false;
  liveSandbox.state = null;
  liveSandbox.offline = false;
  liveCloneFixture.current = null;
});
afterEach(() => {
  liveCloneFixture.current?.spine.dispose();
  liveCloneFixture.current = null;
  resetNegotiatedManifests();
  cleanUpQueueEditTileTest();
  directory.older.clear();
});

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

function record(
  chatKind: ChatKind | null,
  hostId: string,
): ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> {
  return {
    chatId: CHAT_ARTIFACT.id,
    ownerUserId: OWNER,
    originHostId: hostId,
    title: CHAT_ARTIFACT.name,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 2,
    visibility: "private",
    origin: "own",
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    ...(chatKind === null ? {} : { chatKind }),
  };
}

function cloneButton(): HTMLElement | null {
  return screen.queryByTestId("chat-older-computer-clone");
}

interface Setup {
  readonly tileOwner?: string | undefined;
  readonly kind: ChatKind | null;
  /** Whether the task's own computer is the chat's, or another. */
  readonly onTaskComputer: boolean;
  /** `null`: the lane has said nothing; else the lane's answer. */
  readonly result: Partial<ChatMigrationResult> | null;
  /** The chat's computer shows a handshake of the older line. */
  readonly handshakeOlder: boolean;
  /** The host directory says the chat's computer is older. */
  readonly directoryOlder: boolean;
}

/** A chat this window did not make, set up as `input` says. */
async function openChat(input: Setup): Promise<void> {
  if (input.tileOwner === undefined) renderChatTile();
  else renderChatTileForOwner(input.tileOwner);
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByRole("button", { name: "Send" });
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    if (!input.onTaskComputer) handleHostIds.set(liveHandle(), TASK_HOST);
    if (input.directoryOlder) directory.older.add(CHAT_ARTIFACT.hostId);
    if (input.handshakeOlder) {
      recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, BASE_COMPUTER_METHODS);
    }
    liveHandle()
      .store.getState()
      .applyChatRecords([record(input.kind, CHAT_ARTIFACT.hostId)], null);
    liveHandle().store.setState({
      chatMigration:
        input.result === null
          ? { generation: null, seq: null, result: null, lastFinished: null }
          : {
              generation: "generation-1",
              seq: 1,
              result: { ...DONE, ...input.result },
              lastFinished: null,
            },
    });
  });
}

const OLDER_BY_HANDSHAKE: Setup = {
  kind: null,
  onTaskComputer: true,
  result: null,
  handshakeOlder: true,
  directoryOlder: false,
};

const OLDER_BY_DIRECTORY: Setup = {
  kind: null,
  onTaskComputer: false,
  result: {},
  handshakeOlder: false,
  directoryOlder: true,
};

it.each([
  [
    "destroyed sandbox, snapshot owner",
    false,
    { tag: undefined, expected: OWNER },
    "traycer",
  ],
  [
    "destroyed sandbox, explicit owner",
    false,
    { tag: "other-owner", expected: "other-owner" },
    null,
  ],
  [
    "offline restored tile, snapshot owner",
    true,
    { tag: undefined, expected: COLLABORATOR },
    "traycer",
  ],
  [
    "offline restored tile, explicit owner",
    true,
    { tag: "other-owner", expected: "other-owner" },
    null,
  ],
  [
    "offline restored tile, owned by viewer",
    true,
    { tag: undefined, expected: OWNER },
    null,
  ],
] as const)(
  "uses the admitted or explicit owner for a %s",
  async (_scenario, offline, owner, harnessId) => {
    const target = listedCloneComputer("destination-host", OWNER);
    liveCloneFixture.current = {
      hostId: "destination-host",
      spine: target.spine,
      directory: target.directory,
    };
    cloneOffer.real = true;
    hostState.sessionSettings = null;
    const snapshotOwner =
      offline && owner.expected !== OWNER ? COLLABORATOR : OWNER;
    hostState.sessionOwnerUserId = snapshotOwner;
    if (snapshotOwner !== OWNER) chatHarness.install("viewer", []);
    liveSandbox.state = offline
      ? null
      : {
          kind: "destroyed",
          ended: {
            name: "Source sandbox",
            end: {
              state: "destroyed",
              destroyedAt: 1,
              actor: "you",
              cause: "verb",
              idleMinutes: null,
            },
          },
        };
    const previous = boundAccountPreferences();
    bindAccountPreferences({ accountId: OWNER, legacyEmail: null });
    onTestFinished(() => bindAccountPreferences(previous));
    useComposerRunSettingsStore.getState().setGlobalRunSettings(
      "destination-host",
      {
        ...QUEUED_SETTINGS,
        harnessId: "traycer",
        model: "target-model",
        profileId: null,
        profileBinding: undefined,
      },
      Date.now(),
    );
    const { rerender } = renderChatTileForOwner(owner.tag);
    const registry = __getChatSessionRegistryForTests();
    await waitFor(() => {
      const source = registry
        .listHandlesForHost(EPIC_ID, CHAT_ARTIFACT.hostId)
        .find((handle) => handle.chatId === CHAT_ARTIFACT.id);
      expect(source?.store.getState()).toMatchObject({
        snapshotLoaded: true,
        access: { ownerUserId: snapshotOwner },
        chat: { settings: null },
      });
    });
    act(() => {
      liveHandle()
        .store.getState()
        .applyChatRecordRefs(
          [
            {
              chatId: CHAT_ARTIFACT.id,
              ownerUserId: snapshotOwner,
              originHostId: CHAT_ARTIFACT.hostId,
              title: "Source sandbox chat",
              runSettingsSummary: "traycer",
              pendingMove: false,
            },
          ],
          null,
          false,
          OWNER,
        );
    });

    if (offline) {
      liveSandbox.offline = true;
      rerender();
    }
    if (offline) {
      const banner = within(
        await screen.findByTestId(`chat-dead-tile-${CHAT_ARTIFACT.id}`),
      );
      if (snapshotOwner === OWNER) {
        fireEvent.click(banner.getByRole("button", { name: "Change host" }));
        expect(
          await screen.findByRole("dialog", { name: "Change host" }),
        ).toBeTruthy();
        expect(target.requests).toEqual([]);
        return;
      }
      fireEvent.click(banner.getByRole("button", { name: "Clone" }));
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: "Continue on another host" }),
      );
    }
    await target.retried;

    expect(target.requests[0].forkSource?.sourceOwnerUserId).toBe(
      owner.expected,
    );
    expect(target.requests[1].settings?.harnessId ?? null).toBe(harnessId);
  },
);

describe("a chat that states no kind, on a computer this app reached that runs an older Traycer", () => {
  it("clones the tile owner's listed harness when another owner has the same chat id", async () => {
    const target = listedCloneComputer("destination-host", OWNER);
    liveCloneFixture.current = {
      hostId: "destination-host",
      spine: target.spine,
      directory: target.directory,
    };
    cloneOffer.real = true;
    const legacy = legacyChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: CHAT_ARTIFACT.hostId,
      owner: OWNER,
      title: "Personal legacy title",
      settings: QUEUED_SETTINGS,
    });
    onTestFinished(() => legacy.dispose());
    handleHostIds.set(legacy, CHAT_ARTIFACT.hostId);
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, BASE_COMPUTER_METHODS);
    legacy.store.setState({
      chatMigration: {
        generation: null,
        seq: null,
        result: null,
        lastFinished: null,
      },
    });
    renderChatTileWithSession("team-owner", legacy);
    await waitFor(() =>
      expect(
        legacy.store.getState().chats.byId[CHAT_ARTIFACT.id]?.settings,
      ).toEqual(QUEUED_SETTINGS),
    );
    act(() => {
      legacy.store.getState().applyChatRecords(
        [
          {
            ...record("bot", CHAT_ARTIFACT.hostId),
            title: "Personal legacy title",
            revision: 0,
            docResident: true,
            origin: "own",
          },
        ],
        null,
      );
    });
    await waitFor(() =>
      expect(
        legacy.store.getState().chats.byId[CHAT_ARTIFACT.id]?.chatKind,
      ).toBe("bot"),
    );
    expect(legacy.store.getState().chats.byId[CHAT_ARTIFACT.id].title).toBe(
      "Personal legacy title",
    );
    __getChatSessionRegistryForTests().disposeAll();
    const previous = boundAccountPreferences();
    bindAccountPreferences({ accountId: OWNER, legacyEmail: null });
    onTestFinished(() => bindAccountPreferences(previous));
    act(() => {
      legacy.store.getState().applyChatRecordRefs(
        [
          {
            chatId: CHAT_ARTIFACT.id,
            ownerUserId: OWNER,
            originHostId: CHAT_ARTIFACT.hostId,
            title: "Personal",
            pendingMove: false,
            runSettingsSummary: "codex",
          },
          {
            chatId: CHAT_ARTIFACT.id,
            ownerUserId: "team-owner",
            originHostId: CHAT_ARTIFACT.hostId,
            title: "Team",
            pendingMove: false,
            runSettingsSummary: "traycer",
          },
        ],
        null,
        false,
        OWNER,
      );
      useComposerRunSettingsStore.getState().setGlobalRunSettings(
        "destination-host",
        {
          ...QUEUED_SETTINGS,
          harnessId: "traycer",
          model: "target-model",
          profileId: null,
          profileBinding: undefined,
        },
        Date.now(),
      );
    });
    expect(cloneOffer.seen.at(-1)).toMatchObject({
      listedSourceOwnerUserId: "team-owner",
    });
    fireEvent.click(screen.getByTestId("chat-older-computer-clone"));
    await target.retried;
    expect(target.requests).toHaveLength(2);
    expect(target.requests[0].settings).toBeNull();
    expect(target.requests[0].forkSource).toMatchObject({
      sourceOwnerUserId: "team-owner",
    });
    expect(target.requests[1].title).toBe("");
    expect(target.requests[1].settings).toMatchObject({
      harnessId: "traycer",
      model: "target-model",
      profileId: null,
    });
  });

  it("offers Clone beside the notice and Update now, and a click clones this chat from its computer with its own record", async () => {
    await openChat(OLDER_BY_HANDSHAKE);

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    const button = screen.getByRole("button", { name: "Clone" });
    expect(button.getAttribute("data-testid")).toBe(
      "chat-older-computer-clone",
    );
    expect(cloneOffer.calls).toEqual([]);

    fireEvent.click(button);

    expect(cloneOffer.calls).toHaveLength(1);
    const args = cloneOffer.calls[0] as UseChatCloneOnHostSwitchArgs;
    expect(args).toMatchObject({
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      sourceHostId: CHAT_ARTIFACT.hostId,
      sourceTitle: CHAT_ARTIFACT.name,
      sourceOwnerUserId: OWNER,
    });
    expect(typeof args.tabId).toBe("string");
    // The clone's retry reads the chat's settings when it needs them, from the
    // chat's computer: this entry point hands the hook only the document
    // entry's tuple, which a registry chat has none of.
    expect(args.documentSettings).toBeNull();
    expect(Object.keys(args)).not.toContain("askSourceComputer");
    expect(Object.keys(args)).not.toContain("sourceSettings");
    expect(Object.keys(args)).not.toContain("settings");
  });

  it("leaves the open tile's own session as the first stale place a clone's retry reads the chat's settings", async () => {
    await openChat(OLDER_BY_HANDSHAKE);

    expect(
      sessionRunSettings({
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        sourceHostId: CHAT_ARTIFACT.hostId,
      }),
    ).toEqual(QUEUED_SETTINGS);
  });

  it("offers no Clone for a chat that states a kind there, which keeps the notice and Update now", async () => {
    await openChat({ ...OLDER_BY_HANDSHAKE, kind: "bot" });

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });
});

describe("a chat nothing says is open, on another computer", () => {
  it("offers Clone beside the older notice when the directory says that computer is older", async () => {
    await openChat(OLDER_BY_DIRECTORY);

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(cloneButton()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));
    expect(cloneOffer.calls).toHaveLength(1);
    expect(cloneOffer.calls[0]).toMatchObject({
      chatId: CHAT_ARTIFACT.id,
      sourceHostId: CHAT_ARTIFACT.hostId,
    });
  });

  it("offers none while the directory says nothing of it, only the neutral notice", async () => {
    await openChat({ ...OLDER_BY_DIRECTORY, directoryOlder: false });

    expect(screen.getByText(NEUTRAL_NOTICE)).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });
});

describe("a notice that is not the older-computer one", () => {
  it("offers no Clone beside the task's own computer's not-yet-checked chat, though the directory says it is older", async () => {
    await openChat({
      kind: null,
      onTaskComputer: true,
      result: null,
      handshakeOlder: false,
      directoryOlder: true,
    });

    expect(screen.getByText(NEUTRAL_NOTICE)).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });

  it("offers none beside a chat being updated", async () => {
    await openChat({
      kind: null,
      onTaskComputer: true,
      result: { kindlessAreUpdating: true },
      handshakeOlder: false,
      directoryOlder: true,
    });

    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });

  it("offers none beside a chat that could not be checked", async () => {
    await openChat({
      kind: null,
      onTaskComputer: true,
      result: {
        uncheckedChatIds: [
          { ownerUserId: OWNER, chatId: "chat-1", reason: "no-evidence" },
        ],
      },
      handshakeOlder: false,
      directoryOlder: true,
    });

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });

  it("offers none beside the notice of a chat its computer says it could not check, on another computer", async () => {
    await openChat(OLDER_BY_DIRECTORY);
    expect(cloneButton()).not.toBeNull();

    act(() => {
      chatHarness.callbacks().onPersonWriteChanged({
        kind: "personWriteChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatKind: null,
        personWriteRefusal: { code: "CHAT_NOT_CHECKED", reason: "unchecked" },
      });
    });

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });

  it("offers none beside an agent chat's notice", async () => {
    await openChat({
      kind: "agent",
      onTaskComputer: true,
      result: {},
      handshakeOlder: false,
      directoryOlder: true,
    });

    expect(screen.getByText(AGENT_NOTICE)).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });
});

describe("the Clone button", () => {
  it("does not clone when no computer is connected at click time and the pool serves", async () => {
    await openChat(OLDER_BY_HANDSHAKE);
    cloneOffer.readUnavailableOnPool = true;

    fireEvent.click(screen.getByRole("button", { name: "Clone" }));

    expect(cloneOffer.calls).toEqual([]);
  });

  it("is disabled while a clone runs, and offers no click then", async () => {
    cloneOffer.cloning = true;
    await openChat(OLDER_BY_HANDSHAKE);

    const button = screen.getByRole("button", { name: "Clone" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(cloneOffer.calls).toEqual([]);
  });

  it("is disabled while the pool serves without a connected computer", async () => {
    cloneOffer.unavailableOnPool = true;
    await openChat(OLDER_BY_HANDSHAKE);

    expect(
      screen.getByRole("button", { name: "Clone" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("is enabled when nothing holds it", async () => {
    await openChat(OLDER_BY_HANDSHAKE);

    expect(
      screen.getByRole("button", { name: "Clone" }).hasAttribute("disabled"),
    ).toBe(false);
  });
});
