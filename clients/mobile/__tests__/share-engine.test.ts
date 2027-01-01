import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  ShareEngine,
  type ShareChat,
  type ShareDestination,
} from "../src/share/share-engine";
import {
  SHARED_CREDENTIALS_KEY,
  type SharedContext,
} from "../src/share/shared-items";
import type { ShareMessage } from "../src/share/share-message";
import { SEND_TIMEOUT_MS } from "../src/share/share-send";
import {
  CHAT_SETTINGS,
  ME,
  MY_SIGN_IN,
  NO_TRACY_SETTINGS,
  computer,
  credentials,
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
const PERSONAL: AccountContext = { type: "PERSONAL" };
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
  settings: CHAT_SETTINGS,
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
  return engine.send({
    userId: ME,
    accountContext: PERSONAL,
    destination,
    message: NOTE,
    ids: IDS,
  });
}

/** One chat as `epic.listCloudChats` lists it. */
function cloudRow(options: {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerHostId: string;
}) {
  return {
    identity: {
      taskId: options.taskId,
      chatId: options.chatId,
      ownerUserId: ME,
    },
    ownerHostId: options.ownerHostId,
    createdAt: 1,
    visibility: "private",
    title: options.chatId,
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
      tracySettings: NO_TRACY_SETTINGS,
    });
    const engine = await engineOver(items, [target]);

    await engine.send({
      userId: ME,
      accountContext: { type: "TEAM", teamId: "team-1" },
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

  it.each([
    {
      link: "a link that is a word of the shared text only once",
      text: "Read https://x.co/doc",
      paragraphs: ["Read https://x.co/doc"],
    },
    {
      link: "a link that a longer one in the text only begins with",
      text: "Read https://x.co/doc2",
      paragraphs: ["Read https://x.co/doc2", null, "https://x.co/doc"],
    },
  ])("holds $link", async ({ text, paragraphs }) => {
    const target = serving("records", CHAT);
    accepts(target);
    const engine = await engineOver(signedInItems(false), [target]);

    await engine.send({
      userId: ME,
      accountContext: PERSONAL,
      destination: picked(target),
      ids: IDS,
      message: { note: "", text, url: "https://x.co/doc", images: [] },
    });

    expect(target.sends[0].frame.content).toEqual({
      type: "doc",
      content: paragraphs.map((line) =>
        line === null
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text: line }] },
      ),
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
        accountContext: PERSONAL,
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
    settings: CHAT_SETTINGS,
    personWriteRefusal: null,
  };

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
          : {
              chats: [
                cloudRow({
                  taskId: TRACY_TASK,
                  chatId: TRACY.chatId,
                  ownerHostId: chatHostId,
                }),
              ],
            },
      error: null,
    });
  }

  const askedOf = (target: FakeComputer): string[] =>
    target.relay.unaryRequests.map((request) => request.method);

  const BY_COMPUTER = { ...CHAT_SETTINGS, model: "last-used-here" };
  const OTHER = { ...CHAT_SETTINGS, model: "last-used-elsewhere" };

  /** Shares to `destination`, a chat nobody has written in, on one computer. */
  async function shareToUnused(
    destination: "tracy" | "chat",
    tracySettings: SharedContext["tracySettings"],
  ): Promise<{ target: FakeComputer; sending: Promise<void> }> {
    const state = destination === "tracy" ? TRACY : CHAT;
    const target = serving("records", { ...state, settings: null });
    knowsTracy(target, TRACY_TASK, target.hostId);
    accepts(target);
    const items = signedInItems(true);
    items.choose({
      userId: ME,
      tracyEnabled: true,
      accountContext: PERSONAL,
      tracySettings,
    });
    const engine = await engineOver(items, [target]);
    const sending = share(
      engine,
      destination === "tracy" ? { kind: "tracy" } : picked(target),
    );
    return { target, sending };
  }

  it.each<{
    readonly whose: string;
    readonly tracySettings: SharedContext["tracySettings"];
    readonly settings: ChatRunSettings;
  }>([
    {
      whose: "her computer's",
      tracySettings: { byHostId: { "my-mac": BY_COMPUTER }, other: OTHER },
      settings: BY_COMPUTER,
    },
    {
      whose: "the fallback",
      tracySettings: { byHostId: { "another-mac": BY_COMPUTER }, other: OTHER },
      settings: OTHER,
    },
  ])(
    "starts her unused chat with $whose settings",
    async ({ tracySettings, settings }) => {
      const { target, sending } = await shareToUnused("tracy", tracySettings);

      await sending;

      expect(target.sends[0].frame.settings).toEqual(settings);
    },
  );

  it.each<{
    readonly chat: string;
    readonly destination: "tracy" | "chat";
    readonly tracySettings: SharedContext["tracySettings"];
  }>([
    {
      chat: "her unused chat when no settings are known for its computer",
      destination: "tracy",
      tracySettings: { byHostId: { "another-mac": BY_COMPUTER }, other: null },
    },
    {
      chat: "another unused chat, whatever she was last sent with",
      destination: "chat",
      tracySettings: { byHostId: { "my-mac": BY_COMPUTER }, other: OTHER },
    },
  ])("refuses $chat", async ({ destination, tracySettings }) => {
    const { target, sending } = await shareToUnused(destination, tracySettings);

    await expect(sending).rejects.toMatchObject({ code: "refused" });

    expect(target.sends).toEqual([]);
  });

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

/** What the person does in the app while a share is under way. */
const WITHDRAWALS = [
  {
    change: "a sign-out",
    destination: "chat",
    code: "sign-in",
    apply: (items: MemoryShareItems) => {
      items.values.delete(SHARED_CREDENTIALS_KEY);
    },
  },
  {
    change: "another account",
    destination: "chat",
    code: "sign-in",
    apply: (items: MemoryShareItems) => {
      items.signIn(
        credentials("user-other", "family-other", 0, MY_SIGN_IN.savedAt),
      );
    },
  },
  {
    change: "Tracy turned off",
    destination: "tracy",
    code: "tracy-off",
    apply: (items: MemoryShareItems) => {
      items.choose({
        userId: ME,
        tracyEnabled: false,
        accountContext: { type: "PERSONAL" },
        tracySettings: NO_TRACY_SETTINGS,
      });
    },
  },
  {
    change: "a change of the billed account",
    destination: "chat",
    code: "no-access",
    apply: (items: MemoryShareItems) => {
      items.choose({
        userId: ME,
        tracyEnabled: true,
        accountContext: { type: "TEAM", teamId: "team-1" },
        tracySettings: NO_TRACY_SETTINGS,
      });
    },
  },
] as const;

describe.each(WITHDRAWALS)(
  "$change during a share",
  ({ destination, code, apply }) => {
    async function setUp() {
      const epicId =
        destination === "tracy" ? assistantTaskIdFor(ME) : CHAT.epicId;
      const target = serving("records", { ...CHAT, epicId });
      target.relay.unaryResponseFor = ({ method }) => ({
        result:
          method === "epic.openAssistant"
            ? { epicId, botChatId: CHAT.chatId }
            : {
                chats: [
                  cloudRow({
                    taskId: epicId,
                    chatId: CHAT.chatId,
                    ownerHostId: target.hostId,
                  }),
                ],
              },
        error: null,
      });
      const items = signedInItems(true);
      const engine = await engineOver(items, [target]);
      const start = () =>
        share(
          engine,
          destination === "tracy" ? { kind: "tracy" } : picked(target),
        );
      return { target, items, start };
    }

    it("writes nothing when it comes while the chat is opening", async () => {
      const { target, items, start } = await setUp();
      target.onSubscribe = () => apply(items);

      await expect(start()).rejects.toMatchObject({ code });

      expect(target.sends).toEqual([]);
    });

    it("replays nothing after a dropped connection, and stays unconfirmed", async () => {
      const { target, items, start } = await setUp();
      target.onSend = () => {
        apply(items);
        target.relay.dropCurrentConnection();
      };

      await expect(start()).rejects.toMatchObject({ code: "unconfirmed" });

      expect(target.sends).toHaveLength(1);
    });
  },
);

describe("a failure before anything went out", () => {
  it("is offline, not unconfirmed, when asking for Tracy fails", async () => {
    const target = serving("records", CHAT);
    target.relay.unaryError = { code: "RPC_ERROR", message: "it broke" };
    const engine = await engineOver(signedInItems(true), [target]);

    await expect(share(engine, { kind: "tracy" })).rejects.toMatchObject({
      name: "ShareFailure",
      code: "offline",
    });
  });

  it("is offline, not unconfirmed, when the keychain fails as Send is pressed", async () => {
    const target = serving("records", CHAT);
    const items = signedInItems(false);
    const engine = await engineOver(items, [target]);
    vi.spyOn(items, "get").mockRejectedValue(new Error("Keychain error"));

    await expect(share(engine, picked(target))).rejects.toMatchObject({
      name: "ShareFailure",
      code: "offline",
    });

    expect(target.relay.attachGrants).toEqual([]);
  });

  it("is offline, not unconfirmed, when the keychain fails while connecting", async () => {
    const target = serving("records", CHAT);
    const items = signedInItems(false);
    const world = shareWorld([target]);
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const answer = await world.fetch(input, init);
        vi.spyOn(items, "get").mockRejectedValue(new Error("Keychain error"));
        return answer;
      },
    );
    const engine = await ShareEngine.open(items, world.network);
    engines.push(engine);

    await expect(share(engine, picked(target))).rejects.toMatchObject({
      name: "ShareFailure",
      code: "offline",
    });

    expect(target.relay.attachGrants).toEqual([]);
  });
});

describe("the chats a task offers", () => {
  const TASK = "task-1";
  const LISTED = { taskId: TASK, hostId: "my-mac" };

  function listed(chats: readonly ShareChat[]): string[] {
    return chats.map((chat) => chat.destination.chatId);
  }

  function lists(
    target: FakeComputer,
    cloud: readonly object[],
    records: readonly object[],
  ): void {
    target.relay.unaryResponseFor = ({ method }) => ({
      result:
        method === "epic.listCloudChats"
          ? { chats: cloud }
          : {
              kind: "snapshot",
              listStamp: null,
              chats: records,
              publicationRedirectRevision: null,
            },
      error: null,
    });
  }

  function cloudChat(
    chatId: string,
    chatKind: "bot" | "thread" | "agent" | undefined,
    parentChatId: string | null,
  ) {
    return {
      ...cloudRow({ taskId: TASK, chatId, ownerHostId: "my-mac" }),
      parentChatId,
      ...(chatKind === undefined ? {} : { chatKind }),
    };
  }

  function record(
    chatId: string,
    change: {
      readonly ownerUserId?: string;
      readonly origin?: "own" | "foreign";
      readonly archived?: boolean;
      readonly pendingMove?: boolean;
    },
  ) {
    return {
      chatId,
      ownerUserId: ME,
      originHostId: "my-mac",
      title: chatId,
      isTitleEditedByUser: false,
      parentChatId: null,
      parentKind: "none",
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      evicted: false,
      starterUserId: ME,
      pendingMove: false,
      publicId: null,
      ownerEpoch: null,
      ...change,
    };
  }

  it("are bots and threads, and a chat of no stated kind only without a parent", async () => {
    const target = serving("records", CHAT);
    lists(
      target,
      [
        cloudChat("bot", "bot", null),
        cloudChat("thread", "thread", "bot"),
        cloudChat("agent", "agent", "bot"),
        cloudChat("unstated-root", undefined, null),
        cloudChat("unstated-child", undefined, "bot"),
      ],
      [],
    );
    const engine = await engineOver(signedInItems(false), [target]);

    expect(listed(await engine.chats(LISTED)).sort()).toEqual([
      "bot",
      "thread",
      "unstated-root",
    ]);
  });

  it("come from the computer's own records when the cloud lists none", async () => {
    const target = serving("records", CHAT);
    lists(
      target,
      [],
      [
        record("mine", {}),
        record("teams", { ownerUserId: "user-other" }),
        record("someone-elses", {
          ownerUserId: "user-other",
          origin: "foreign",
        }),
        record("archived", { archived: true }),
        record("moving", { pendingMove: true }),
      ],
    );
    const engine = await engineOver(signedInItems(false), [target]);

    const chats = await engine.chats(LISTED);

    expect(listed(chats).sort()).toEqual(["mine", "teams"]);
    expect(chats.filter((chat) => chat.team)).toEqual([
      expect.objectContaining({ title: "teams" }),
    ]);
  });

  it("are asked of the computer that listed the task, though the person's own is online", async () => {
    const lister = computer({
      hostId: "team-box",
      owner: TEAMS,
      connectivity: "connectable",
    });
    const own = serving("records", CHAT);
    lists(lister, [], [record("kept-there", {})]);
    lists(own, [], []);
    const engine = await engineOver(signedInItems(false), [own, lister]);

    const chats = await engine.chats({ taskId: TASK, hostId: lister.hostId });

    expect(listed(chats)).toEqual(["kept-there"]);
    expect(own.relay.unaryRequests).toEqual([]);
  });

  it("take the cloud's row over the record of the same person's chat, and only that one", async () => {
    const target = serving("records", CHAT);
    lists(
      target,
      [{ ...cloudChat("shared-id", "bot", null), isArchived: true }],
      [
        record("shared-id", {}),
        record("shared-id", { ownerUserId: "user-other" }),
      ],
    );
    const engine = await engineOver(signedInItems(false), [target]);

    const chats = await engine.chats(LISTED);

    expect(chats.map((chat) => chat.destination.ownerUserId)).toEqual([
      "user-other",
    ]);
  });

  it("are the cloud's when the computer's records cannot be read", async () => {
    const target = serving("records", CHAT);
    target.relay.unaryResponseFor = ({ method }) =>
      method === "epic.listCloudChats"
        ? {
            result: { chats: [cloudChat("bot", "bot", null)] },
            error: null,
          }
        : {
            result: null,
            error: {
              code: "RPC_ERROR",
              message: "it broke",
              holders: undefined,
            },
          };
    const engine = await engineOver(signedInItems(false), [target]);

    expect(listed(await engine.chats(LISTED))).toEqual(["bot"]);
  });

  it("are refused once signed out, though the cloud had listed some", async () => {
    const target = serving("records", CHAT);
    const items = signedInItems(false);
    // Signed out after the cloud's answer, so asking for records finds it.
    target.relay.unaryResponseFor = () => {
      items.values.delete(SHARED_CREDENTIALS_KEY);
      return {
        result: { chats: [cloudChat("bot", "bot", null)] },
        error: null,
      };
    };
    const engine = await engineOver(items, [target]);

    await expect(engine.chats(LISTED)).rejects.toMatchObject({
      code: "sign-in",
    });
  });

  it("show a computer that came online since the last list", async () => {
    const reader = computer({
      hostId: "my-laptop",
      owner: MINE,
      connectivity: "connectable",
    });
    const target = computer({
      hostId: "my-mac",
      owner: MINE,
      connectivity: "offline",
    });
    lists(reader, [cloudChat("bot", "bot", null)], []);
    // Back online, the computer that listed the task is the one asked.
    lists(target, [cloudChat("bot", "bot", null)], []);
    const engine = await engineOver(signedInItems(false), [reader, target]);
    await expect(engine.chats(LISTED)).resolves.toMatchObject([
      { online: false },
    ]);

    target.row = {
      ...target.row,
      status: { ...target.row.status, connectivity: "connectable" },
    };

    await expect(engine.chats(LISTED)).resolves.toMatchObject([
      { online: true },
    ]);
  });
});

describe("the tasks a share offers", () => {
  it("name the computer that listed them", async () => {
    const team = computer({
      hostId: "team-box",
      owner: TEAMS,
      connectivity: "connectable",
    });
    const own = computer({
      hostId: "my-mac",
      owner: MINE,
      connectivity: "connectable",
    });
    own.relay.unaryResult = {
      tasks: [
        {
          epic: {
            light: {
              id: "task-1",
              title: "Ship it",
              initialUserPrompt: "",
              ticketCount: 0,
              specCount: 0,
              storyCount: 0,
              reviewCount: 0,
              status: "active",
              createdAt: 1,
              updatedAt: 2,
              createdBy: ME,
              version: "1",
            },
            permission: null,
            repos: [],
            workspaces: [],
            roomInfo: null,
          },
          pinned: false,
        },
      ],
      hasMore: false,
    };
    const engine = await engineOver(signedInItems(false), [team, own]);

    await expect(engine.tasks("", null)).resolves.toEqual({
      tasks: [{ taskId: "task-1", title: "Ship it", hostId: "my-mac" }],
      cursor: null,
    });
  });

  it("are read once a computer has come online", async () => {
    const target = computer({
      hostId: "my-mac",
      owner: MINE,
      connectivity: "offline",
    });
    target.relay.unaryResult = { tasks: [], hasMore: false };
    const online = {
      ...target.row,
      status: { ...target.row.status, connectivity: "connectable" as const },
    };
    const engine = await engineOver(signedInItems(false), [target]);
    await expect(engine.tasks("word", null)).rejects.toMatchObject({
      code: "offline",
    });

    target.row = online;

    await expect(engine.tasks("word", null)).resolves.toEqual({
      tasks: [],
      cursor: null,
    });
  });
});
