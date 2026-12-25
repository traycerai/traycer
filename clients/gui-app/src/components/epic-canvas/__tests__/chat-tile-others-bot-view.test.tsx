/**
 * The chat tile of a colleague's bot and of a team's. The task keeps no record
 * of such a chat, so only the task's list of cloud chats says that it is a
 * bot's.
 */
import "./chat-tile-queue-edit-stubs";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  CloudChatSummaryV16,
  ListCloudChatsResponseV16,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { listedComputer } from "@/components/epic-canvas/renderers/__tests__/listed-clone-wire-test-support";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import {
  setCourierDetailedView,
  setDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  listNoChatRecord,
  renderChatTileForOwner,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

/** What the tile's calls to the skill store reach. */
const store = vi.hoisted(
  (): { shell: { readonly request: unknown } | null } => ({ shell: null }),
);

vi.mock("@/hooks/skill-store/use-skill-store-reads", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/skill-store/use-skill-store-reads")
  >()),
  useSkillStoreViewer: () => ({
    auth: { skillsRequest: store.shell?.request },
    userId: "owner-1",
  }),
}));

// jsdom measures the message box as tall as the pane, which leaves a list
// that mounts after it no room for a row.
const MESSAGE_BOX = vi.hoisted(() => ({
  setElement: () => undefined,
  element: null,
  height: 120,
}));
vi.mock("@/hooks/ui/use-measured-element-height", () => ({
  useMeasuredElementHeight: () => MESSAGE_BOX,
}));

let shell: SkillStoreShell;

beforeEach(() => {
  resetQueueEditTileTest();
  listNoChatRecord();
  forgetChatCreatedHere(CHAT_ARTIFACT.id);
  hostState.turnRunning = false;
  shell = new SkillStoreShell();
  store.shell = shell;
});

afterEach(() => {
  cleanUpQueueEditTileTest();
  liveCloneFixture.current?.spine.dispose();
  liveCloneFixture.current = null;
  setDefaultDetailedView(false);
  // The view a case picked for the chat, as another window's clear drops it.
  window.localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
});

/** The person the harness signs in. */
const VIEWER = "owner-1";
const COLLEAGUE = "colleague-1";
const TEAM = "env_team";

type CloudChatList = Promise<ListCloudChatsResponseV16>;

/** The list with the chat in it, a new bot's of `ownerUserId` unless `fields` say otherwise. */
function listed(
  ownerUserId: string,
  fields: Partial<CloudChatSummaryV16>,
): ListCloudChatsResponseV16 {
  return {
    chats: [
      {
        ...cloudRowOwnedBy({
          taskId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          ownerUserId,
          isOwnedByViewer: ownerUserId === VIEWER,
          ownerHostId: CHAT_ARTIFACT.hostId,
        }),
        chatKind: "bot",
        oldHistory: { version: 1, state: "new" },
        ...fields,
      },
    ],
  };
}

function failedRead(): CloudChatList {
  return Promise.reject(
    new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "the computer is out of reach",
      requestId: "cloud-chats",
      method: "epic.listCloudChats",
      fatalDetails: null,
    }),
  );
}

/** Has the computer `hostId` serve the task, which answers with `list`. */
function serveTaskFrom(hostId: string, list: () => CloudChatList): void {
  liveCloneFixture.current = listedComputer(
    hostId,
    VIEWER,
    new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "cloud-chats",
      handlers: { "epic.listCloudChats": list },
    }),
  );
}

/**
 * Opens the chat of `ownerUserId` on that person's or team's computer, while
 * another computer serves the task. `tagged`: the tab names the owner itself.
 */
function openChatOf(
  ownerUserId: string,
  options: { readonly tagged: boolean; readonly list: () => CloudChatList },
): { readonly rerender: () => void } {
  hostState.sessionOwnerUserId = ownerUserId;
  chatHarness.install(ownerUserId === COLLEAGUE ? "viewer" : "owner", []);
  serveTaskFrom("task-computer", options.list);
  return renderChatTileForOwner(options.tagged ? ownerUserId : undefined);
}

const MESSAGE = "Host chat content";

/** What the tile draws: `transcript` is the full one of a chat not known to be a bot's. */
function drawn(): "loading" | "conversation" | "detailed" | "transcript" {
  if (screen.queryByText(MESSAGE) === null) {
    screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`);
    return "loading";
  }
  if (eye() === null) return "transcript";
  return eye()?.getAttribute("aria-pressed") === "true"
    ? "detailed"
    : "conversation";
}

function eye(): HTMLElement | null {
  return screen.queryByRole("button", { name: /detailed view$/i });
}

function transcriptList(): Element {
  const list = document.querySelector("[data-chat-transcript]");
  if (list === null) throw new Error("no transcript is drawn");
  return list;
}

/** Whose workers' skill changes the tile asked for. */
function askedForWorkersOf(): readonly unknown[] {
  return shell.callsTo("worker-changes").map(({ body }) => body);
}

const THIS_CHAT = [{ taskId: EPIC_ID, chatId: CHAT_ARTIFACT.id }];

describe("a bot's chat the task has no record of", () => {
  it.each<readonly [string, string, Partial<CloudChatSummaryV16>]>([
    ["a colleague's bot", COLLEAGUE, {}],
    ["a team's bot a colleague started", TEAM, { isOwnedByViewer: false }],
    ["a team's bot the viewer started", TEAM, { isOwnedByViewer: true }],
  ])(
    "opens %s in its conversation, with the eye, and asks what its workers changed",
    async (_whose, owner, fields) => {
      openChatOf(owner, {
        tagged: true,
        list: () => Promise.resolve(listed(owner, fields)),
      });
      await settleLegendList();

      expect(drawn()).toBe("conversation");
      expect(askedForWorkersOf()).toEqual(THIS_CHAT);
    },
  );

  it("stays as it is when the connection drops and when another computer comes to serve the task", async () => {
    const { rerender } = openChatOf(COLLEAGUE, {
      tagged: true,
      list: () => Promise.resolve(listed(COLLEAGUE, {})),
    });
    await settleLegendList();
    const list = transcriptList();
    const expectAsItWas = async (): Promise<void> => {
      await settleLegendList();
      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("conversation");
    };

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    await expectAsItWas();

    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    serveTaskFrom("other-computer", () => answer.promise);
    rerender();
    await expectAsItWas();

    answer.resolve(failedRead());
    await expectAsItWas();
  });

  it.each([
    ["the tab", true],
    ["the chat's own session", false],
  ])(
    "waits two seconds from the snapshot for the list where %s names the owner, and moves nothing for a later answer",
    async (_namedBy, tagged) => {
      const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
      hostState.firstSnapshotAfterMs = 1_000;
      openChatOf(COLLEAGUE, { tagged, list: () => answer.promise });
      await advanceLegendListTime(2_900);
      expect(drawn()).toBe("loading");
      await advanceLegendListTime(200);
      await settleLegendList();
      expect(drawn()).toBe("transcript");
      const list = transcriptList();

      answer.resolve(listed(COLLEAGUE, {}));
      await settleLegendList();

      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("detailed");
      const press = eye();
      if (press === null) throw new Error("no eye is drawn");
      fireEvent.click(press);
      await settleLegendList();
      expect(drawn()).toBe("conversation");
    },
  );

  it.each([
    ["by this device's default", () => setDefaultDetailedView(true)],
    [
      "by their choice for the chat",
      () => setCourierDetailedView(CHAT_ARTIFACT.id, true),
    ],
  ])(
    "waits for no list for one who sees bots in Detailed view %s",
    async (_how, seeInDetail) => {
      seeInDetail();
      const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
      openChatOf(COLLEAGUE, { tagged: true, list: () => answer.promise });
      await settleLegendList();
      expect(drawn()).toBe("transcript");
      const list = transcriptList();

      answer.resolve(listed(COLLEAGUE, {}));
      await settleLegendList();
      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("detailed");
    },
  );

  it("waits for the list for one who chose this conversation on a device that shows bots in Detailed view", async () => {
    setDefaultDetailedView(true);
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    openChatOf(COLLEAGUE, { tagged: true, list: () => answer.promise });
    await settleLegendList();
    expect(drawn()).toBe("loading");

    answer.resolve(listed(COLLEAGUE, {}));
    await settleLegendList();
    expect(drawn()).toBe("conversation");
  });

  it("draws the transcript at once when the list fails, and keeps it through the next computer's answer", async () => {
    const { rerender } = openChatOf(COLLEAGUE, {
      tagged: true,
      list: failedRead,
    });
    await settleLegendList();
    expect(drawn()).toBe("transcript");
    const list = transcriptList();

    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    serveTaskFrom("other-computer", () => answer.promise);
    rerender();
    await settleLegendList();
    expect(drawn()).toBe("transcript");

    answer.resolve(listed(COLLEAGUE, {}));
    await settleLegendList();
    expect(transcriptList()).toBe(list);
    expect(drawn()).toBe("detailed");
  });
});

describe("an old bot's chat the task has no record of", () => {
  it("draws its messages from before as an old conversation, whole until one is sent", async () => {
    openChatOf(COLLEAGUE, {
      tagged: true,
      list: () =>
        Promise.resolve(
          listed(COLLEAGUE, { oldHistory: { version: 1, state: "unfolded" } }),
        ),
    });
    await settleLegendList();

    // As the viewer's own old bot: its conversation is these rows, so there is
    // no other view to offer, and nothing about its history is in question.
    expect(drawn()).toBe("transcript");
    expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
    expect(askedForWorkersOf()).toEqual(THIS_CHAT);
  });

  it("folds its messages from before one sent since", async () => {
    hostState.begunQueuedMessageIds = ["message-since"];
    openChatOf(COLLEAGUE, {
      tagged: true,
      list: () =>
        Promise.resolve(
          listed(COLLEAGUE, {
            oldHistory: {
              version: 1,
              state: "folded",
              messageId: "message-since",
              at: 2,
            },
          }),
        ),
    });
    await settleLegendList();

    expect(screen.getByTestId("old-history-fold").textContent).toContain(
      "Earlier conversation",
    );
    expect(screen.queryByText(MESSAGE)).toBeNull();
    expect(screen.getByText("edited queue item")).toBeTruthy();
  });
});

describe("a chat that is no other person's bot", () => {
  it.each<readonly [string, Partial<CloudChatSummaryV16>]>([
    ["a colleague's worker", { chatKind: "agent" }],
    [
      "a colleague's chat that states no kind",
      { chatKind: undefined, oldHistory: undefined },
    ],
  ])("keeps the full transcript of %s", async (_whose, fields) => {
    openChatOf(COLLEAGUE, {
      tagged: true,
      list: () => Promise.resolve(listed(COLLEAGUE, fields)),
    });
    await settleLegendList();

    expect(drawn()).toBe("transcript");
    expect(askedForWorkersOf()).toEqual([]);
  });

  it("neither holds nor changes the viewer's own chat before its record comes, whatever its row says", async () => {
    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    openChatOf(VIEWER, { tagged: true, list: () => answer.promise });
    await settleLegendList();
    expect(drawn()).toBe("transcript");

    answer.resolve(listed(VIEWER, {}));
    await settleLegendList();
    expect(drawn()).toBe("transcript");
    expect(askedForWorkersOf()).toEqual([]);
  });
});
