import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { ShareEngine, type ShareDestination } from "../src/share/share-engine";
import type { ShareMessage } from "../src/share/share-message";
import { SEND_TIMEOUT_MS } from "../src/share/share-send";
import {
  CHAT_SETTINGS,
  ME,
  computer,
  shareWorld,
  signedInItems,
  type ChatLine,
  type ChatState,
  type FakeComputer,
  type MemoryShareItems,
} from "./share-test-support";

const MINE: HostListItem["owner"] = { kind: "user", id: ME };
const TEAMS: HostListItem["owner"] = {
  kind: "team",
  id: "team-1",
  name: "Team",
};
const IDS = { messageId: "message-1", clientActionId: "action-1" };
const NOTE: ShareMessage = {
  note: "Look at this",
  text: null,
  url: null,
  images: [],
};
const CHAT: ChatState = {
  epicId: "task-1",
  chatId: "chat-1",
  ownerUserId: ME,
  canAct: true,
  personWriteRefusal: null,
};

const engines: ShareEngine[] = [];

async function engineOver(
  items: MemoryShareItems,
  computers: readonly FakeComputer[],
): Promise<ShareEngine> {
  const world = shareWorld(computers);
  vi.stubGlobal("fetch", world.fetch);
  const engine = await ShareEngine.open(items, world.network);
  engines.push(engine);
  return engine;
}

function picked(
  target: FakeComputer,
): Extract<ShareDestination, { kind: "chat" }> {
  return {
    kind: "chat",
    taskId: CHAT.epicId,
    chatId: CHAT.chatId,
    ownerUserId: CHAT.ownerUserId,
    hostId: target.hostId,
  };
}

function share(
  engine: ShareEngine,
  destination: ShareDestination,
): Promise<void> {
  return engine.send({ userId: ME, destination, message: NOTE, ids: IDS });
}

function accepts(target: FakeComputer): void {
  target.onSend = (sent) => {
    void target.acknowledge(sent, "accepted", null);
  };
}

/** A computer of the person's own, serving `CHAT` on `line`. */
function serving(line: ChatLine, state: ChatState): FakeComputer {
  const target = computer({
    hostId: "my-mac",
    owner: MINE,
    connectivity: "connectable",
  });
  target.serve(line, state);
  return target;
}

beforeEach(() => {
  retireAllRemoteSessions();
});

afterEach(() => {
  for (const engine of engines.splice(0)) engine.close();
  retireAllRemoteSessions();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each<ChatLine>(["records", "windowed"])(
  "sharing to a chat whose computer serves the %s line",
  (line) => {
    it("is sent once the computer accepted it", async () => {
      const target = serving(line, CHAT);
      const engine = await engineOver(signedInItems(false), [target]);
      const received = new Promise<void>((resolve) => {
        target.onSend = () => resolve();
      });
      let settled = false;
      const sending = share(engine, picked(target)).then(() => {
        settled = true;
      });
      await received;
      expect(settled).toBe(false);

      await target.acknowledge(target.sends[0], "accepted", null);

      await sending;
      expect(target.sends).toHaveLength(1);
      expect(target.relay.errors).toEqual([]);
    });
  },
);

describe("what a share puts on the chat's stream", () => {
  it("is the note, text, link and picture as the composer builds them, billed as chosen and sent as the person", async () => {
    const target = serving("records", CHAT);
    accepts(target);
    const items = signedInItems(false);
    items.choose({
      userId: ME,
      tracyEnabled: false,
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    const engine = await engineOver(items, [target]);

    await engine.send({
      userId: ME,
      destination: picked(target),
      ids: IDS,
      message: {
        note: "  Look at this  ",
        text: "first\r\n@someone /command",
        url: "https://example.test/page",
        images: [
          {
            id: "image-1",
            fileName: "photo.jpg",
            mimeType: "image/jpeg",
            size: 3,
            base64: "AQID",
          },
        ],
      },
    });

    const paragraph = (text: string) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    expect(target.sends[0].frame).toMatchObject({
      ...IDS,
      epicId: CHAT.epicId,
      chatId: CHAT.chatId,
      sender: { type: "user", userId: ME },
      accountContext: { type: "TEAM", teamId: "team-1" },
      settings: CHAT_SETTINGS,
    });
    expect(target.sends[0].frame.content).toEqual({
      type: "doc",
      content: [
        paragraph("Look at this"),
        { type: "paragraph" },
        paragraph("first"),
        paragraph("@someone /command"),
        { type: "paragraph" },
        paragraph("https://example.test/page"),
        {
          type: "paragraph",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "image-1",
                fileName: "photo.jpg",
                mimeType: "image/jpeg",
                size: 3,
                byHashEligible: true,
                b64content: "AQID",
              },
            },
          ],
        },
      ],
    });
  });

  it("does not repeat a link the shared text already holds", async () => {
    const target = serving("records", CHAT);
    accepts(target);
    const engine = await engineOver(signedInItems(false), [target]);

    await engine.send({
      userId: ME,
      destination: picked(target),
      ids: IDS,
      message: {
        note: "",
        text: "Read https://example.test/page",
        url: "https://example.test/page",
        images: [],
      },
    });

    expect(target.sends[0].frame.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Read https://example.test/page" }],
        },
      ],
    });
  });
});

describe("a picked chat that cannot take the share", () => {
  it.each([
    {
      change: "has another owner",
      state: { ...CHAT, ownerUserId: "user-other" },
      message: "You can't send messages to this chat.",
    },
    {
      change: "is no longer writable",
      state: { ...CHAT, canAct: false },
      message: "You can't send messages to this chat.",
    },
    {
      change: "refuses the person's messages",
      state: {
        ...CHAT,
        personWriteRefusal: { code: "paused", reason: "This bot is paused." },
      },
      message: "This bot is paused.",
    },
  ])("sends nothing when it $change", async ({ state, message }) => {
    const target = serving("records", state);
    const engine = await engineOver(signedInItems(false), [target]);

    await expect(share(engine, picked(target))).rejects.toMatchObject({
      code: "no-access",
      message,
    });

    expect(target.sends).toEqual([]);
  });

  it("sends nothing when its computer is gone", async () => {
    const target = serving("records", CHAT);
    const engine = await engineOver(signedInItems(false), [target]);

    await expect(
      share(engine, { ...picked(target), hostId: "gone" }),
    ).rejects.toMatchObject({ code: "no-access" });

    expect(target.relay.attachGrants).toEqual([]);
  });

  it("does not dial its computer while that is offline, and sends once it is back", async () => {
    const target = serving("records", CHAT);
    accepts(target);
    const online = target.row;
    target.row = {
      ...online,
      status: { ...online.status, connectivity: "offline" },
    };
    const engine = await engineOver(signedInItems(false), [target]);

    await expect(share(engine, picked(target))).rejects.toMatchObject({
      code: "offline",
    });
    expect(target.relay.attachGrants).toEqual([]);

    target.row = online;
    await share(engine, picked(target));
    expect(target.sends).toHaveLength(1);
  });

  it("sends nothing under an account the sheet did not open with", async () => {
    const target = serving("records", CHAT);
    const engine = await engineOver(signedInItems(false), [target]);

    await expect(
      engine.send({
        userId: "user-other",
        destination: picked(target),
        message: NOTE,
        ids: IDS,
      }),
    ).rejects.toMatchObject({ code: "sign-in" });

    expect(target.relay.attachGrants).toEqual([]);
  });
});

describe("a share that gets no plain yes", () => {
  it("reports the computer's refusal", async () => {
    const target = serving("records", CHAT);
    target.onSend = (sent) => {
      void target.acknowledge(sent, "rejected", "The queue is full.");
    };
    const engine = await engineOver(signedInItems(false), [target]);

    await expect(share(engine, picked(target))).rejects.toMatchObject({
      code: "refused",
      message: "The queue is full.",
    });
  });

  it("sends the same message id again after a reconnect", async () => {
    const target = serving("records", CHAT);
    target.onSend = (sent) => {
      if (target.sends.length === 1) {
        target.relay.dropCurrentConnection();
        return;
      }
      void target.acknowledge(sent, "accepted", null);
    };
    const engine = await engineOver(signedInItems(false), [target]);

    await share(engine, picked(target));

    expect(target.sends.map((sent) => sent.frame.messageId)).toEqual([
      IDS.messageId,
      IDS.messageId,
    ]);
    expect(target.sends[1].frame).toEqual(target.sends[0].frame);
  });

  it("stays unconfirmed when access is lost after the message went out", async () => {
    const target = serving("records", CHAT);
    target.onSend = () => {
      target.serve("records", { ...CHAT, canAct: false });
      target.relay.dropCurrentConnection();
    };
    const engine = await engineOver(signedInItems(false), [target]);

    await expect(share(engine, picked(target))).rejects.toMatchObject({
      code: "unconfirmed",
    });

    expect(target.sends).toHaveLength(1);
  });

  it("is unconfirmed when no answer comes after the message went out", async () => {
    const target = serving("records", CHAT);
    const engine = await engineOver(signedInItems(false), [target]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const received = new Promise<void>((resolve) => {
      target.onSend = () => resolve();
    });
    const outcome = expect(share(engine, picked(target))).rejects.toMatchObject(
      { code: "unconfirmed" },
    );
    await received;

    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);

    await outcome;
  });

  it("is offline when the chat never opens, so nothing went out", async () => {
    const target = serving("records", CHAT);
    target.relay.subscribeAnswer = null;
    const engine = await engineOver(signedInItems(false), [target]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const outcome = expect(share(engine, picked(target))).rejects.toMatchObject(
      { code: "offline" },
    );
    await vi.waitFor(() =>
      expect(target.relay.subscribeParams).toHaveLength(1),
    );

    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);

    await outcome;
    expect(target.sends).toEqual([]);
  });
});

describe("sharing to Tracy", () => {
  const TRACY_TASK = assistantTaskIdFor(ME);
  const TRACY: ChatState = {
    epicId: TRACY_TASK,
    chatId: "tracy-chat",
    ownerUserId: ME,
    canAct: true,
    personWriteRefusal: null,
  };

  function row(ownerHostId: string) {
    return {
      identity: {
        taskId: TRACY_TASK,
        chatId: TRACY.chatId,
        ownerUserId: ME,
      },
      ownerHostId,
      createdAt: 1,
      visibility: "private",
      title: "Tracy",
      isTitleEditedByUser: false,
      parentChatId: null,
      isArchived: false,
      runSettingsSummary: null,
      metadataUpdatedAt: 1,
      headSha256: null,
      publishedAt: null,
      throughRecordSeq: null,
      isOwnedByViewer: true,
      publicId: null,
    };
  }

  /** Answers the account's lists: Tracy's chat runs on `chatHostId`. */
  function knowsTracy(
    asked: FakeComputer,
    epicId: string,
    chatHostId: string,
  ): void {
    asked.relay.unaryResponseFor = ({ method }) => ({
      result:
        method === "epic.openAssistant"
          ? { epicId, botChatId: TRACY.chatId }
          : { chats: [row(chatHostId)] },
      error: null,
    });
  }

  const askedOf = (target: FakeComputer): string[] =>
    target.relay.unaryRequests.map((request) => request.method);

  it("finds her from the account and sends on the computer her chat runs on, never asking a team's", async () => {
    const team = computer({
      hostId: "team-box",
      owner: TEAMS,
      connectivity: "connectable",
    });
    const asked = computer({
      hostId: "my-laptop",
      owner: MINE,
      connectivity: "connectable",
    });
    const runsHer = serving("records", TRACY);
    knowsTracy(asked, TRACY_TASK, runsHer.hostId);
    accepts(runsHer);
    const engine = await engineOver(signedInItems(true), [
      team,
      asked,
      runsHer,
    ]);

    await share(engine, { kind: "tracy" });

    expect(runsHer.sends[0].frame).toMatchObject({
      epicId: TRACY_TASK,
      chatId: TRACY.chatId,
    });
    expect(askedOf(asked)).toEqual([
      "epic.openAssistant",
      "epic.listCloudChats",
    ]);
    expect(team.relay.attachGrants).toEqual([]);
  });

  it("sends nothing while only a team's computer is online", async () => {
    const team = computer({
      hostId: "team-box",
      owner: TEAMS,
      connectivity: "connectable",
    });
    const engine = await engineOver(signedInItems(true), [team]);

    await expect(share(engine, { kind: "tracy" })).rejects.toMatchObject({
      code: "offline",
    });

    expect(team.relay.attachGrants).toEqual([]);
  });

  it("sends nothing when her chat is listed on a computer that is not the person's own", async () => {
    const team = computer({
      hostId: "team-box",
      owner: TEAMS,
      connectivity: "connectable",
    });
    const mine = serving("records", TRACY);
    knowsTracy(mine, TRACY_TASK, team.hostId);
    const engine = await engineOver(signedInItems(true), [mine, team]);

    await expect(share(engine, { kind: "tracy" })).rejects.toMatchObject({
      code: "no-access",
    });

    expect(team.relay.attachGrants).toEqual([]);
    expect(mine.sends).toEqual([]);
  });

  it("sends nothing while she is off on this phone", async () => {
    const mine = serving("records", TRACY);
    const engine = await engineOver(signedInItems(false), [mine]);

    await expect(share(engine, { kind: "tracy" })).rejects.toMatchObject({
      code: "tracy-off",
    });

    expect(mine.relay.attachGrants).toEqual([]);
  });

  it("sends nothing when the computer answers with another task than her own", async () => {
    const mine = serving("records", TRACY);
    knowsTracy(mine, "some-other-task", mine.hostId);
    const engine = await engineOver(signedInItems(true), [mine]);

    await expect(share(engine, { kind: "tracy" })).rejects.toMatchObject({
      code: "no-access",
    });

    expect(askedOf(mine)).toEqual(["epic.openAssistant"]);
    expect(mine.sends).toEqual([]);
  });
});
