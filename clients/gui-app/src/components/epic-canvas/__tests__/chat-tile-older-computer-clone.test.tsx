import "./chat-tile-queue-edit-stubs";
import { openMovedChatTab } from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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
  ChatAccessVerdict,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import type {
  ChatKind,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatSandboxState } from "@/lib/sandboxes/chat-sandbox-state";
import { sessionRunSettings } from "./../renderers/clone-retry-settings";
import type { UseChatCloneOnHostSwitchArgs } from "./../renderers/use-chat-clone-on-host-switch";
import {
  listedCloneSession,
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
const UPDATING_NOTICE = "This bot is read-only until its update finishes.";
const UNCHECKED_NOTICE =
  "We couldn't finish checking this bot. It's read-only for now.";
const AGENT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";
const OWNER = "owner-1";
const COLLABORATOR = "collaborator-1";
/** The task's own computer when a case puts the chat on another. */
const TASK_HOST = "host-task";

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

beforeEach(() => {
  resetNegotiatedManifests();
  resetQueueEditTileTest();
  hostState.turnRunning = false;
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
  resetNegotiatedManifests();
  liveCloneFixture.current?.spine.dispose();
  liveCloneFixture.current = null;
  cleanUpQueueEditTileTest();
});

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

function record(
  chatKind: ChatKind | null,
  hostId: string,
): CompatibleChatRecordSummary {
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
    ownerEpoch: 0,
    ...(chatKind === null ? {} : { chatKind }),
  };
}

function cloneButton(): HTMLElement | null {
  return screen.queryByTestId("chat-older-computer-clone");
}

interface Setup {
  readonly tileOwner?: string | undefined;
  readonly kind: ChatKind | null;
  /** Whether the connected chat stream omits `1.63` access verdicts. */
  readonly olderHost: boolean;
  /** Optional host verdict override after opening on `1.63`. */
  readonly verdict?: {
    readonly chatRole: ChatRoleFact;
    readonly accessVerdict: ChatAccessVerdict;
  };
}

/** A chat set up on a `1.63` or older `<1.63` stream. */
async function openChat(input: Setup): Promise<void> {
  hostState.accessPublicationSupported = !input.olderHost;
  if (input.olderHost) {
    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, ["epic.listChatRecords"]);
  }
  if (input.tileOwner === undefined) renderChatTile();
  else renderChatTileForOwner(input.tileOwner);
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("Host chat content");
  act(() => {
    if (input.kind !== null) {
      liveHandle()
        .store.getState()
        .applyChatRecords([record(input.kind, CHAT_ARTIFACT.hostId)], null);
    }
    if (input.verdict !== undefined && !input.olderHost) {
      chatHarness.callbacks().onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: input.verdict.chatRole,
        accessVerdict: input.verdict.accessVerdict,
        publication: { kind: "published" },
      });
    }
  });
}

const OLDER_BY_HANDSHAKE: Setup = {
  kind: null,
  olderHost: true,
};

it.each([
  [
    "destroyed sandbox, snapshot owner",
    false,
    { tag: undefined, expected: COLLABORATOR },
    "traycer",
  ],
  [
    "destroyed sandbox, owned by viewer",
    false,
    { tag: undefined, expected: OWNER },
    null,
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
    const snapshotOwner = owner.expected === OWNER ? OWNER : COLLABORATOR;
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
    openMovedChatTab({
      tabId: "tab-queue-edit-steer",
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: CHAT_ARTIFACT.hostId,
    });
    onTestFinished(() => {
      useEpicCanvasStore.getState().discardTabState("tab-queue-edit-steer");
    });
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
              ownerEpoch: 0,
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
    const actions = offline
      ? within(await screen.findByTestId(`chat-dead-tile-${CHAT_ARTIFACT.id}`))
      : screen;
    // Its owner changes the chat's host; anybody else clones it.
    if (snapshotOwner === OWNER) {
      fireEvent.click(
        await actions.findByRole("button", { name: "Change host" }),
      );
      expect(
        await screen.findByRole("dialog", { name: "Change host" }),
      ).toBeTruthy();
      expect(target.requests).toEqual([]);
      return;
    }
    fireEvent.click(await actions.findByRole("button", { name: "Clone" }));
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
    hostState.sessionSettings = null;
    hostState.accessPublicationSupported = false;
    recordNegotiatedHostMethods(CHAT_ARTIFACT.hostId, ["epic.listChatRecords"]);
    const session = listedCloneSession(EPIC_ID);
    onTestFinished(() => session.dispose());
    handleHostIds.set(session, TASK_HOST);
    act(() => {
      session.store.getState().applyChatRecords(
        [
          {
            ...record("bot", CHAT_ARTIFACT.hostId),
            title: "Personal title",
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
        session.store.getState().chats.byId[CHAT_ARTIFACT.id],
      ).toMatchObject({
        chatKind: "bot",
        title: "Personal title",
        settings: null,
      }),
    );
    const previous = boundAccountPreferences();
    bindAccountPreferences({ accountId: OWNER, legacyEmail: null });
    onTestFinished(() => bindAccountPreferences(previous));
    act(() => {
      session.store.getState().applyChatRecordRefs(
        [
          {
            chatId: CHAT_ARTIFACT.id,
            ownerUserId: OWNER,
            originHostId: CHAT_ARTIFACT.hostId,
            ownerEpoch: 0,
            title: "Personal",
            pendingMove: false,
            runSettingsSummary: "codex",
          },
          {
            chatId: CHAT_ARTIFACT.id,
            ownerUserId: "team-owner",
            originHostId: CHAT_ARTIFACT.hostId,
            ownerEpoch: 0,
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
    expect(
      session.store.getState().chatRecordRefs.byKey[
        chatRecordKey("team-owner", CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id)
      ],
    ).toMatchObject({
      hostId: CHAT_ARTIFACT.hostId,
      runSettingsSummary: "traycer",
      pendingMove: false,
    });
    renderChatTileWithSession("team-owner", session);
    const clone = await screen.findByTestId("chat-older-computer-clone");
    expect(cloneOffer.seen.at(-1)).toMatchObject({
      epicId: EPIC_ID,
      sourceHostId: CHAT_ARTIFACT.hostId,
      listedSourceOwnerUserId: "team-owner",
    });
    fireEvent.click(clone);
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

  it("never offers the older-computer Update or Clone notice to a non-owner viewer on an older computer", async () => {
    chatHarness.install("viewer", []);
    await openChat(OLDER_BY_HANDSHAKE);

    expect(screen.getByText("Read-only viewer.")).not.toBeNull();
    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.queryByTestId("chat-older-computer-update")).toBeNull();
    expect(cloneButton()).toBeNull();
  });
});

describe("a notice that is not the older-computer one", () => {
  it("offers none beside a chat being updated", async () => {
    await openChat({
      kind: null,
      olderHost: false,
      verdict: {
        chatRole: { kind: "historical", historical: { state: "updating" } },
        accessVerdict: { kind: "refused", code: "updating" },
      },
    });

    expect(screen.getByText(UPDATING_NOTICE)).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });

  it("offers none beside a chat that could not be checked", async () => {
    await openChat({
      kind: null,
      olderHost: false,
      verdict: {
        chatRole: {
          kind: "historical",
          historical: { state: "unchecked", reason: "no-evidence" },
        },
        accessVerdict: { kind: "refused", code: "unchecked-no-evidence" },
      },
    });

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(cloneButton()).toBeNull();
  });

  it("offers none beside an agent chat's notice", async () => {
    await openChat({
      kind: "agent",
      olderHost: false,
      verdict: {
        chatRole: { kind: "agent" },
        accessVerdict: { kind: "refused", code: "agent" },
      },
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
