import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type {
  ChatActiveTurn,
  ChatQueuedPromptItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ProviderId } from "@/components/home/data/landing-options";
import {
  createMessageSessionHarness,
  type MessageSessionChatView,
  type MessageSessionHarness,
} from "@/components/sandboxes/__tests__/message-session-harness";
import { settleKeptPicks } from "@/lib/chats/settle-kept-picks";
import {
  MESSAGE_CONTENT,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  agentOf,
  readKeptPicks,
  useKeptPicksStore,
  type KeptPick,
} from "@/stores/composer/kept-picks-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

const CHAT = {
  userId: "user-1",
  epicId: "epic-1",
  chatId: "chat-1",
  hostId: "host-1",
};

const FULL_ACCESS: ChatRunSettings = {
  harnessId: "claude",
  profileId: null,
  model: "opus",
  reasoningEffort: "high",
  serviceTier: null,
  ultracode: false,
  permissionMode: "full_access",
  agentMode: "regular",
};
const ON_AUTO: ChatRunSettings = { ...FULL_ACCESS, permissionMode: "auto" };
const ON_CURSOR: ChatRunSettings = {
  ...FULL_ACCESS,
  harnessId: "cursor",
  model: "composer",
  reasoningEffort: null,
};

const AUTO: KeptPick = { agent: null, permissionMode: "auto" };

const APPROVAL: MessageSessionChatView["pendingApprovals"][number] = {
  kind: "tool",
  approvalId: "approval-1",
  toolName: "edit",
  description: "Apply change",
  input: null,
  planId: null,
  actions: [],
  requestedAt: 2,
  reason: null,
  reviewing: null,
};

function view(settings: ChatRunSettings): MessageSessionChatView {
  return {
    settings,
    queue: { status: "idle", items: [] },
    runStatus: "idle",
    activeTurn: null,
    turnInProgress: false,
    pendingApprovals: [],
  };
}

function turn(turnId: string, harnessId: ProviderId): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId,
    status: "running",
    harnessId,
    model: "model",
    profileId: null,
    userMessageId: "message-running",
    startedAt: 2,
    updatedAt: 2,
    reasoningEffort: null,
    serviceTier: null,
  };
}

function running(
  settings: ChatRunSettings,
  activeTurn: ChatActiveTurn,
): MessageSessionChatView {
  return {
    ...view(settings),
    runStatus: "running",
    activeTurn,
    turnInProgress: true,
  };
}

function waiting(
  queueItemId: string,
  settings: ChatRunSettings,
  sender: ChatQueuedPromptItem["sender"],
): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId,
    messageId: `message-${queueItemId}`,
    message: {
      kind: "user",
      content: MESSAGE_CONTENT,
      browserAnnotations: [],
    },
    sender,
    settings,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

const PERSON = { type: "user", userId: "user-1" } as const;

interface HostWrite {
  readonly settings: ChatRunSettings;
  readonly answered: Promise<ChatRunSettings | null>;
  readonly answer: (taken: ChatRunSettings | null) => void;
}

interface Settling {
  readonly host: MessageSessionHarness;
  readonly writes: HostWrite[];
  /** The latest of what the settlement reported. */
  readonly settled: () => boolean | undefined;
  readonly start: () => void;
}

/** A live chat on the host, and the settlement over its session. */
function settling(own: ChatRunSettings): Settling {
  const host = createMessageSessionHarness({ ...CHAT, settings: own });
  const writes: HostWrite[] = [];
  const reports: boolean[] = [];
  return {
    host,
    writes,
    settled: () => reports.at(-1),
    start: () => {
      const settlement = settleKeptPicks({
        session: host.handle.store,
        chat: CHAT,
        knowsAuto: () => (harnessId) =>
          harnessId === "claude" || harnessId === "codex",
        writeSettings: (settings) => {
          let answer: HostWrite["answer"] = () => undefined;
          const answered = new Promise<ChatRunSettings | null>((resolve) => {
            answer = resolve;
          });
          writes.push({ settings, answered, answer });
          return answered;
        },
        onSettled: (settled) => reports.push(settled),
      });
      onTestFinished(() => {
        settlement.dispose();
        host.handle.dispose();
      });
      settlement.step();
    },
  };
}

/** The host's answer to a write, once the settlement has read it. */
async function answerWrite(
  write: HostWrite,
  taken: ChatRunSettings | null,
): Promise<void> {
  write.answer(taken);
  await write.answered;
}

function framesOf<K extends ChatSubscribeClientFrame["kind"]>(
  host: MessageSessionHarness,
  kind: K,
): Array<Extract<ChatSubscribeClientFrame, { kind: K }>> {
  return host.sent.filter(
    (frame): frame is Extract<ChatSubscribeClientFrame, { kind: K }> =>
      frame.kind === kind,
  );
}

function keep(pick: KeptPick): void {
  useKeptPicksStore.getState().keep(CHAT, pick, {
    agent: agentOf(FULL_ACCESS),
    permissionMode: "full_access",
  });
}

/** A message of the person's held for this chat, so what is kept stays. */
function holdMessage(): void {
  usePendingSandboxSendStore.setState({
    sends: {
      "send-1": pendingSend({
        userId: CHAT.userId,
        epicId: CHAT.epicId,
        request: { kind: "message", chatId: CHAT.chatId },
      }),
    },
  });
}

afterEach(() => {
  useKeptPicksStore.setState({ byChat: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
});

describe("a kept Auto and the chat's own settings", () => {
  it("writes the chat's own current values with Auto and ends the pick once the host has taken them", async () => {
    const chat = settling(FULL_ACCESS);
    const changed = { ...FULL_ACCESS, model: "sonnet" };
    chat.host.showChat(view(changed));
    keep(AUTO);
    chat.start();

    expect(chat.writes.map((write) => write.settings)).toEqual([
      { ...changed, permissionMode: "auto" },
    ]);
    expect(chat.settled()).toBe(false);
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");

    await answerWrite(chat.writes[0], chat.writes[0].settings);

    expect(chat.settled()).toBe(true);
    expect(readKeptPicks(CHAT)).toBeNull();
    expect(chat.writes).toHaveLength(1);
  });

  it("asks a refused write again on the next connection and not on the next snapshot", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO);
    chat.start();
    await answerWrite(chat.writes[0], null);

    chat.host.showChat({
      ...view(FULL_ACCESS),
      pendingApprovals: [APPROVAL],
    });
    expect(chat.writes).toHaveLength(1);
    expect(chat.settled()).toBe(false);

    chat.host.reconnect();
    chat.host.showChat(view(FULL_ACCESS));
    expect(chat.writes).toHaveLength(2);
  });

  it("writes after the person's unanswered send, from the settings the chat has then", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    const send = chat.host.handle.store.getState().sendMessage({
      content: MESSAGE_CONTENT,
      sender: PERSON,
      settings: { ...FULL_ACCESS, model: "sonnet" },
      attachments: [],
      deliveryPolicy: "auto",
      restore: null,
    });
    if (send === null) throw new Error("the message did not go out");
    keep(AUTO);
    chat.start();
    expect(chat.writes).toEqual([]);

    chat.host.showChat(view({ ...FULL_ACCESS, model: "sonnet" }));
    expect(chat.writes).toEqual([]);
    chat.host.acknowledgeSend(send.clientActionId);

    expect(chat.writes.map((write) => write.settings)).toEqual([
      { ...ON_AUTO, model: "sonnet" },
    ]);
  });

  it("puts Auto on the chat's own provider while the picked one has no model, and keeps that provider", async () => {
    const chat = settling(FULL_ACCESS);
    const unlisted = {
      ...agentOf(FULL_ACCESS),
      harnessId: "codex" as const,
      model: "",
    };
    chat.host.showChat(view(FULL_ACCESS));
    keep({ agent: unlisted, permissionMode: "auto" });
    chat.start();

    expect(chat.writes.map((write) => write.settings)).toEqual([ON_AUTO]);
    await answerWrite(chat.writes[0], ON_AUTO);

    expect(readKeptPicks(CHAT)?.agent).toEqual(unlisted);
    expect(readKeptPicks(CHAT)?.permissionMode).toBeNull();
  });
});

describe("a kept Auto and the turn that runs", () => {
  it("tells the turn once and counts it done when the host accepts", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(running(ON_AUTO, turn("turn-1", "claude")));
    keep(AUTO);
    chat.start();

    chat.host.showChat({
      ...running(ON_AUTO, turn("turn-1", "claude")),
      pendingApprovals: [APPROVAL],
    });
    const told = framesOf(chat.host, "activePermissionModeUpdate");
    expect(told.map((frame) => frame.permissionMode)).toEqual(["auto"]);
    expect(chat.settled()).toBe(false);

    chat.host.answerAction(
      told[0].clientActionId,
      "activePermissionModeUpdate",
      "accepted",
    );
    expect(chat.settled()).toBe(true);
    expect(framesOf(chat.host, "activePermissionModeUpdate")).toHaveLength(1);
  });

  it("tells a second turn too while a held message keeps Auto kept", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(running(ON_AUTO, turn("turn-1", "claude")));
    holdMessage();
    keep(AUTO);
    chat.start();
    chat.host.answerAction(
      framesOf(chat.host, "activePermissionModeUpdate")[0].clientActionId,
      "activePermissionModeUpdate",
      "accepted",
    );

    chat.host.showChat(running(ON_AUTO, turn("turn-2", "claude")));

    expect(
      framesOf(chat.host, "activePermissionModeUpdate").map(
        (frame) => frame.permissionMode,
      ),
    ).toEqual(["auto", "auto"]);
  });

  it("sends nothing for a turn that has not named its provider, and tells it once it has", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat({
      ...view(ON_AUTO),
      runStatus: "running",
      turnInProgress: true,
    });
    keep(AUTO);
    chat.start();

    expect(chat.host.sent).toEqual([]);
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");

    chat.host.showChat(running(ON_AUTO, turn("turn-1", "claude")));
    const told = framesOf(chat.host, "activePermissionModeUpdate");
    expect(told.map((frame) => frame.permissionMode)).toEqual(["auto"]);
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");

    chat.host.answerAction(
      told[0].clientActionId,
      "activePermissionModeUpdate",
      "accepted",
    );
    expect(readKeptPicks(CHAT)).toBeNull();
  });
});

describe("a kept Auto and the waiting messages", () => {
  it("puts the person's waiting message on Auto with its own model, and is done when the queue shows it", () => {
    const chat = settling(ON_AUTO);
    const mine = waiting("mine", { ...FULL_ACCESS, model: "haiku" }, PERSON);
    const agents = waiting("agents", FULL_ACCESS, {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Builder",
      reply: { expectsReply: false },
      inReplyTo: null,
    });
    const already = waiting("already", ON_AUTO, PERSON);
    const shown = (first: ChatQueuedPromptItem): MessageSessionChatView => ({
      ...running(ON_AUTO, turn("turn-1", "cursor")),
      queue: { status: "idle", items: [first, agents, already] },
    });
    chat.host.showChat(shown(mine));
    keep(AUTO);
    chat.start();

    const asked = framesOf(chat.host, "queueSettingsUpdate");
    expect(asked.map((frame) => [frame.queueItemId, frame.settings])).toEqual([
      ["mine", { ...mine.settings, permissionMode: "auto" }],
    ]);
    chat.host.answerAction(
      asked[0].clientActionId,
      "queueSettingsUpdate",
      "accepted",
    );
    expect(chat.settled()).toBe(false);

    chat.host.showChat(
      shown({ ...mine, settings: asked[0].settings, updatedAt: 2 }),
    );
    expect(chat.settled()).toBe(true);
    expect(framesOf(chat.host, "queueSettingsUpdate")).toHaveLength(1);
  });

  it("moves a Cursor chat and its waiting message to the kept provider with Auto, and tells the Cursor turn nothing", async () => {
    const chat = settling(ON_CURSOR);
    const mine = waiting("mine", ON_CURSOR, PERSON);
    const shown = (item: ChatQueuedPromptItem): MessageSessionChatView => ({
      ...running(ON_CURSOR, turn("turn-1", "cursor")),
      queue: { status: "idle", items: [item] },
    });
    chat.host.showChat(shown(mine));
    keep({ agent: agentOf(ON_AUTO), permissionMode: "auto" });
    chat.start();

    expect(chat.writes.map((write) => write.settings)).toEqual([ON_AUTO]);
    expect(
      framesOf(chat.host, "queueSettingsUpdate").map((frame) => frame.settings),
    ).toEqual([ON_AUTO]);

    await answerWrite(chat.writes[0], ON_AUTO);
    chat.host.showChat({
      ...shown({ ...mine, settings: ON_AUTO, updatedAt: 2 }),
      settings: ON_AUTO,
    });

    expect(chat.settled()).toBe(true);
    expect(chat.writes).toHaveLength(1);
    expect(framesOf(chat.host, "activePermissionModeUpdate")).toEqual([]);
  });

  it("sends nothing for a chat on a provider that has no Auto, and counts it done", () => {
    const chat = settling(ON_CURSOR);
    chat.host.showChat(view(ON_CURSOR));
    keep(AUTO);
    chat.start();

    expect(chat.writes).toEqual([]);
    expect(chat.host.sent).toEqual([]);
    expect(chat.settled()).toBe(true);
  });
});

describe("what waits for the person, or for the host", () => {
  it("sends nothing for a kept Full access, and ends it once the chat's own settings show it", () => {
    const chat = settling(ON_AUTO);
    const busy = {
      ...running(ON_AUTO, turn("turn-1", "claude")),
      queue: {
        status: "idle" as const,
        items: [waiting("mine", ON_AUTO, PERSON)],
      },
      pendingApprovals: [APPROVAL],
    };
    chat.host.showChat(busy);
    keep({ agent: null, permissionMode: "full_access" });
    chat.start();

    expect(chat.writes).toEqual([]);
    expect(chat.host.sent).toEqual([]);
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("full_access");

    chat.host.showChat({ ...busy, settings: FULL_ACCESS });
    expect(readKeptPicks(CHAT)).toBeNull();
  });

  it("sends nothing on a new connection until that connection's snapshot is in", () => {
    const chat = settling(FULL_ACCESS);
    const busy = running(FULL_ACCESS, turn("turn-1", "claude"));
    chat.host.showChat(busy);
    chat.host.dropConnection();
    chat.host.emitConnectionOpen();
    keep(AUTO);
    chat.start();

    expect(chat.writes).toEqual([]);
    expect(chat.host.sent).toEqual([]);

    chat.host.showChat(busy);
    expect(chat.writes).toHaveLength(1);
  });
});
