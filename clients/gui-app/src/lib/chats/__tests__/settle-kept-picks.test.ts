import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import {
  CHAT_SET_ASIDE_CODE,
  type ChatActiveTurn,
  type ChatQueuedPromptItem,
  type ChatRunSettings,
  type ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ProviderId } from "@/components/home/data/landing-options";
import {
  createMessageSessionHarness,
  EMPTY_CHAT_RECORD,
  type MessageSessionChatRow,
  type MessageSessionChatView,
  type MessageSessionHarness,
} from "@/components/sandboxes/__tests__/message-session-harness";
import {
  settleKeptPicks,
  type KeptAutoState,
} from "@/lib/chats/settle-kept-picks";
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
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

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

const ON_CODEX: ChatRunSettings = {
  ...FULL_ACCESS,
  harnessId: "codex",
  model: "gpt",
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
    ...EMPTY_CHAT_RECORD,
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

/** A started message's row, stamped after the chat's first record. */
function row(messageId: string, userId: string): MessageSessionChatRow {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId },
    message: {
      kind: "user",
      content: MESSAGE_CONTENT,
      browserAnnotations: [],
    },
    timestamp: 10,
    sessionAnchor: null,
  };
}

interface HostWrite {
  readonly settings: ChatRunSettings;
  readonly answered: Promise<ChatRunSettings | null>;
  readonly answer: (taken: ChatRunSettings | null) => void;
}

interface Settling {
  readonly host: MessageSessionHarness;
  readonly writes: HostWrite[];
  /** The latest of what the settlement reported. */
  readonly state: () => KeptAutoState | undefined;
  readonly start: () => void;
  /** What the host's provider list says about Auto, from now on. */
  readonly listProviders: (next: KnowsAuto) => void;
  /** Whether the list calls the sandbox awake, from now on; it starts so. */
  readonly listSandbox: (awake: boolean) => void;
}

type KnowsAuto = (harnessId: ProviderId) => boolean | null;

const LISTED: KnowsAuto = (harnessId) =>
  harnessId === "claude" || harnessId === "codex";

/** A live chat on the host, and the settlement over its session. */
function settling(own: ChatRunSettings): Settling {
  const host = createMessageSessionHarness({ ...CHAT, settings: own });
  const writes: HostWrite[] = [];
  const reports: KeptAutoState[] = [];
  let knows = LISTED;
  let awake = true;
  let step: () => void = () => undefined;
  return {
    host,
    writes,
    state: () => reports.at(-1),
    start: () => {
      const settlement = settleKeptPicks({
        session: host.handle.store,
        chat: CHAT,
        knowsAuto: () => knows,
        writeSettings: (settings) => {
          let answer: HostWrite["answer"] = () => undefined;
          const answered = new Promise<ChatRunSettings | null>((resolve) => {
            answer = resolve;
          });
          writes.push({ settings, answered, answer });
          return answered;
        },
        sandboxAwake: () => awake,
        onState: (state) => reports.push(state),
      });
      onTestFinished(() => {
        settlement.dispose();
        host.handle.dispose();
      });
      step = settlement.step;
      step();
    },
    listProviders: (next) => {
      knows = next;
      step();
    },
    listSandbox: (next) => {
      awake = next;
      step();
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

/** The person's pick over a chat that has `own`. */
function keep(pick: KeptPick, own: ChatRunSettings): void {
  useKeptPicksStore.getState().keep(CHAT, pick, own, null);
}

/**
 * The person's pick in the live box, which shows `box`, with a write over the
 * chat's record. Answers with what tells the store the host took a write.
 */
function pickInLiveBox(
  chat: Settling,
  pick: KeptPick,
  box: ChatRunSettings,
): (taken: ChatRunSettings) => void {
  const record = chat.host.handle.store.getState().chat;
  useKeptPicksStore.getState().keep(CHAT, pick, box, record);
  return (taken) =>
    useKeptPicksStore.getState().writeTaken(CHAT, record, taken);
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
  useKeptPicksStore.setState({ byChat: {}, parked: [] });
  usePendingSandboxSendStore.setState({ sends: {} });
});

describe("a kept Auto and the chat's own settings", () => {
  it("writes the chat's own current values with Auto and ends the pick once the host has taken them", async () => {
    const chat = settling(FULL_ACCESS);
    const changed = { ...FULL_ACCESS, model: "sonnet" };
    chat.host.showChat(view(changed));
    keep(AUTO, changed);
    chat.start();

    expect(chat.writes.map((write) => write.settings)).toEqual([
      { ...changed, permissionMode: "auto" },
    ]);
    expect(chat.state()).toBe("waits");
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");

    await answerWrite(chat.writes[0], chat.writes[0].settings);

    expect(chat.state()).toBe("settled");
    expect(readKeptPicks(CHAT)).toBeNull();
    expect(chat.writes).toHaveLength(1);
  });

  it("asks a refused write again on the next connection and not on the next snapshot", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    chat.start();
    await answerWrite(chat.writes[0], null);

    chat.host.showChat({
      ...view(FULL_ACCESS),
      pendingApprovals: [APPROVAL],
    });
    expect(chat.writes).toHaveLength(1);
    expect(chat.state()).toBe("waits");

    chat.host.reconnect();
    chat.host.showChat(view(FULL_ACCESS));
    expect(chat.writes).toHaveLength(2);
  });

  it("writes after the person's unanswered send, from the settings the chat has then", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    const send = chat.host.handle.store.getState().sendMessage({
      content: sendable(MESSAGE_CONTENT),
      sender: PERSON,
      settings: { ...FULL_ACCESS, model: "sonnet" },
      attachments: [],
      deliveryPolicy: "auto",
      restore: null,
    });
    if (send === null) throw new Error("the message did not go out");
    keep(AUTO, FULL_ACCESS);
    chat.start();
    expect(chat.writes).toEqual([]);

    chat.host.showChat(view({ ...FULL_ACCESS, model: "sonnet" }));
    expect(chat.writes).toEqual([]);
    chat.host.acknowledgeSend(send.clientActionId);

    expect(chat.writes.map((write) => write.settings)).toEqual([
      { ...ON_AUTO, model: "sonnet" },
    ]);
  });

  it("puts Auto on the chat's own model while another model is kept, and keeps that model", async () => {
    const chat = settling(FULL_ACCESS);
    const sonnet = { ...agentOf(FULL_ACCESS), model: "sonnet" };
    chat.host.showChat(view(FULL_ACCESS));
    keep({ agent: sonnet, permissionMode: "auto" }, FULL_ACCESS);
    chat.start();

    expect(chat.writes.map((write) => write.settings)).toEqual([ON_AUTO]);
    await answerWrite(chat.writes[0], ON_AUTO);

    expect(readKeptPicks(CHAT)?.agent).toEqual(sonnet);
    expect(readKeptPicks(CHAT)?.permissionMode).toBeNull();
  });

  it("writes once more over a newer record that still has the old mode, and nothing after that", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view({ ...FULL_ACCESS }));
    keep(AUTO, FULL_ACCESS);
    chat.start();
    chat.host.showChat(view({ ...FULL_ACCESS }));
    expect(chat.writes).toHaveLength(1);

    await answerWrite(chat.writes[0], ON_AUTO);
    expect(chat.writes.map((write) => write.settings)).toEqual([
      ON_AUTO,
      ON_AUTO,
    ]);
    expect(chat.state()).toBe("waits");

    await answerWrite(chat.writes[1], ON_AUTO);
    chat.host.showChat(view({ ...ON_AUTO }));
    expect(chat.state()).toBe("settled");
    expect(chat.writes).toHaveLength(2);
  });

  it("writes again with the agent the chat was given during the write, which the box keeps", async () => {
    const chat = settling(FULL_ACCESS);
    const sonnet = { ...FULL_ACCESS, model: "sonnet" };
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    chat.start();
    chat.host.showChat(view(sonnet));

    await answerWrite(chat.writes[0], ON_AUTO);

    expect(chat.writes[1].settings).toEqual({
      ...sonnet,
      permissionMode: "auto",
    });
    expect(chat.host.handle.store.getState().currentComposerSettings).toEqual(
      sonnet,
    );
  });

  it("shows Auto in the box, on the chat's own agent, once the host has taken the write", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    chat.start();

    await answerWrite(chat.writes[0], ON_AUTO);

    expect(chat.host.handle.store.getState().currentComposerSettings).toEqual(
      ON_AUTO,
    );
  });

  it("leaves the box on Full access that was picked in it during the write", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    chat.start();
    useKeptPicksStore.getState().end(CHAT, "permissionMode");

    await answerWrite(chat.writes[0], ON_AUTO);

    expect(chat.host.handle.store.getState().currentComposerSettings).toEqual(
      FULL_ACCESS,
    );
  });

  it("is not done while a held message waits, though the chat is on Auto", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(view(ON_AUTO));
    holdMessage();
    keep(AUTO, ON_AUTO);
    chat.start();
    expect(chat.state()).toBe("waits");

    usePendingSandboxSendStore.setState({ sends: {} });
    expect(chat.state()).toBe("settled");
  });

  it("sends nothing over the record a written pick was made on, and settles from the next one", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    useKeptPicksStore
      .getState()
      .keep(CHAT, AUTO, FULL_ACCESS, chat.host.handle.store.getState().chat);
    chat.start();

    expect(chat.writes).toEqual([]);
    expect(chat.state()).toBe("waits");

    const sonnet = { ...FULL_ACCESS, model: "sonnet" };
    chat.host.showChat(view(sonnet));
    expect(chat.writes.map((write) => write.settings)).toEqual([
      { ...sonnet, permissionMode: "auto" },
    ]);
    await answerWrite(chat.writes[0], chat.writes[0].settings);

    expect(chat.state()).toBe("settled");
    expect(readKeptPicks(CHAT)).toBeNull();
  });

  it("sends nothing to a host too old for Auto, and keeps the pick", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.useHostWithoutAuto();
    chat.listProviders(() => false);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    chat.start();

    expect(chat.writes).toEqual([]);
    expect(chat.host.sent).toEqual([]);
    expect(chat.state()).toBe("waits");
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");
  });

  it.each([
    {
      what: "the chat's own settings",
      shown: view(ON_CODEX),
    },
    {
      what: "a waiting message",
      shown: {
        ...view(ON_AUTO),
        queue: {
          status: "idle" as const,
          items: [waiting("mine", ON_CODEX, PERSON)],
        },
      },
    },
    {
      what: "the running turn",
      shown: running(ON_AUTO, turn("turn-1", "codex")),
    },
  ])(
    "waits on $what until the host lists its provider, then puts it on Auto",
    ({ shown }) => {
      const chat = settling(shown.settings);
      chat.listProviders((harnessId) => (harnessId === "codex" ? null : true));
      chat.host.showChat(shown);
      keep(AUTO, shown.settings);
      chat.start();

      expect(chat.writes).toEqual([]);
      expect(chat.host.sent).toEqual([]);
      expect(chat.state()).toBe("waits");

      chat.listProviders(LISTED);
      expect(chat.writes.length + chat.host.sent.length).toBe(1);
    },
  );
});

describe("a kept Auto and the turn that runs", () => {
  it("tells the turn once and counts it done when the host accepts", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(running(ON_AUTO, turn("turn-1", "claude")));
    keep(AUTO, ON_AUTO);
    chat.start();

    chat.host.showChat({
      ...running(ON_AUTO, turn("turn-1", "claude")),
      pendingApprovals: [APPROVAL],
    });
    const told = framesOf(chat.host, "activePermissionModeUpdate");
    expect(told.map((frame) => frame.permissionMode)).toEqual(["auto"]);
    expect(chat.state()).toBe("waits");

    chat.host.answerAction(
      told[0].clientActionId,
      "activePermissionModeUpdate",
      "accepted",
    );
    expect(chat.state()).toBe("settled");
    expect(framesOf(chat.host, "activePermissionModeUpdate")).toHaveLength(1);
  });

  it("tells a second turn too while a held message keeps Auto kept", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(running(ON_AUTO, turn("turn-1", "claude")));
    holdMessage();
    keep(AUTO, ON_AUTO);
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
    keep(AUTO, ON_AUTO);
    chat.start();

    expect(chat.host.sent).toEqual([]);
    expect(chat.state()).toBe("waits");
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
    keep(AUTO, ON_AUTO);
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
    expect(chat.state()).toBe("waits");

    chat.host.showChat(
      shown({ ...mine, settings: asked[0].settings, updatedAt: 2 }),
    );
    expect(chat.state()).toBe("settled");
    expect(framesOf(chat.host, "queueSettingsUpdate")).toHaveLength(1);
  });

  it("sends nothing for a Cursor chat with another model kept, and keeps Auto once that model is gone", () => {
    const chat = settling(ON_CURSOR);
    chat.host.showChat({
      ...running(ON_CURSOR, turn("turn-1", "cursor")),
      queue: { status: "idle", items: [waiting("mine", ON_CURSOR, PERSON)] },
    });
    keep({ agent: agentOf(ON_AUTO), permissionMode: "auto" }, ON_CURSOR);
    chat.start();

    expect(chat.writes).toEqual([]);
    expect(chat.host.sent).toEqual([]);
    expect(chat.state()).toBe("settled");
    expect(readKeptPicks(CHAT)?.agent).toEqual(agentOf(ON_AUTO));
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");

    useKeptPicksStore.getState().end(CHAT, "agent");
    expect(chat.state()).toBe("lacks");
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");
  });

  it("sends no update for the person's message that only this window has queued", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(running(ON_AUTO, turn("turn-1", "cursor")));
    const send = chat.host.handle.store.getState().sendMessage({
      content: sendable(MESSAGE_CONTENT),
      sender: PERSON,
      settings: FULL_ACCESS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: null,
    });
    if (send === null) throw new Error("the message did not go out");
    keep(AUTO, ON_AUTO);
    chat.start();

    expect(
      chat.host.handle.store.getState().queue.items.map((item) => item.kind),
    ).toEqual(["prompt"]);
    expect(framesOf(chat.host, "queueSettingsUpdate")).toEqual([]);
  });

  it("is not done at any step of a queued message's start until its turn is on Auto and a snapshot is in", () => {
    const chat = settling(ON_AUTO);
    const mine = waiting("mine", FULL_ACCESS, PERSON);
    chat.host.showChat({
      ...running(ON_AUTO, turn("turn-1", "claude")),
      queue: { status: "idle", items: [mine] },
    });
    keep(AUTO, ON_AUTO);
    chat.start();
    expect(framesOf(chat.host, "queueSettingsUpdate")).toHaveLength(1);
    const accept = (): void => {
      const told = framesOf(chat.host, "activePermissionModeUpdate");
      chat.host.answerAction(
        told[told.length - 1].clientActionId,
        "activePermissionModeUpdate",
        "accepted",
      );
    };
    accept();
    expect(chat.state()).toBe("waits");

    chat.host.changeTurn({
      runStatus: "running",
      activeTurn: null,
      turnInProgress: true,
    });
    expect(chat.state()).toBe("waits");
    chat.host.changeQueue({ status: "idle", items: [] });
    expect(chat.state()).toBe("waits");
    const started = row(mine.messageId, "user-1");
    chat.host.acceptMessage(started);
    expect(chat.state()).toBe("waits");
    chat.host.changeTurn(running(ON_AUTO, turn("turn-2", "claude")));
    expect(chat.state()).toBe("waits");
    accept();
    expect(framesOf(chat.host, "activePermissionModeUpdate")).toHaveLength(2);
    expect(chat.state()).toBe("waits");

    chat.host.showChat({
      ...running(ON_AUTO, turn("turn-2", "claude")),
      messages: [started],
      updatedAt: started.timestamp,
    });
    expect(chat.state()).toBe("settled");
  });

  it("keeps Auto for a chat on a provider that has none, and writes it once the chat's agent knows it", async () => {
    const chat = settling(ON_CURSOR);
    chat.host.showChat(view(ON_CURSOR));
    keep(AUTO, ON_CURSOR);
    chat.start();

    expect(chat.writes).toEqual([]);
    expect(chat.host.sent).toEqual([]);
    expect(chat.state()).toBe("lacks");
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");

    chat.host.showChat(view(FULL_ACCESS));
    expect(chat.writes.map((write) => write.settings)).toEqual([ON_AUTO]);
    await answerWrite(chat.writes[0], ON_AUTO);

    expect(chat.state()).toBe("settled");
    expect(readKeptPicks(CHAT)).toBeNull();
  });
});

describe("a pick written from the live box", () => {
  const SONNET_ON_AUTO: ChatRunSettings = {
    ...FULL_ACCESS,
    model: "sonnet",
    permissionMode: "auto",
  };
  const SONNET_AND_AUTO: KeptPick = {
    agent: agentOf(SONNET_ON_AUTO),
    permissionMode: "auto",
  };

  it("stays kept over the same record while the sandbox is not awake, and ends once it is again", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    chat.listSandbox(false);
    chat.start();
    const taken = pickInLiveBox(chat, SONNET_AND_AUTO, FULL_ACCESS);

    taken(SONNET_ON_AUTO);

    expect(chat.state()).toBe("settled");
    expect(readKeptPicks(CHAT)?.agent).toEqual(agentOf(SONNET_ON_AUTO));
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");

    chat.listSandbox(true);

    expect(readKeptPicks(CHAT)).toBeNull();
    expect(chat.writes).toEqual([]);
  });

  it("is not ended by the host's answer to an earlier write", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    chat.start();
    const haiku = { ...agentOf(FULL_ACCESS), model: "haiku" };
    const taken = pickInLiveBox(chat, SONNET_AND_AUTO, FULL_ACCESS);
    pickInLiveBox(chat, { agent: haiku, permissionMode: null }, SONNET_ON_AUTO);

    taken(SONNET_ON_AUTO);

    expect(readKeptPicks(CHAT)?.agent).toEqual(haiku);
  });

  it("does not take the answer to a write made over an older record for a newer one's", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    chat.start();
    const takenFirst = pickInLiveBox(chat, SONNET_AND_AUTO, FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    pickInLiveBox(chat, AUTO, SONNET_ON_AUTO);

    takenFirst(SONNET_ON_AUTO);

    expect(chat.state()).toBe("waits");
  });

  it("waits for its own write's answer after an earlier one was taken", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    chat.listSandbox(false);
    chat.start();
    pickInLiveBox(chat, SONNET_AND_AUTO, FULL_ACCESS)(SONNET_ON_AUTO);
    expect(chat.state()).toBe("settled");

    pickInLiveBox(
      chat,
      {
        agent: { ...agentOf(FULL_ACCESS), model: "haiku" },
        permissionMode: null,
      },
      SONNET_ON_AUTO,
    );

    expect(chat.state()).toBe("waits");
  });
});

describe("a kept Auto while a message waits in the chat's tile", () => {
  it("puts Auto on the chat's settings and keeps it until the message no longer waits", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    const unpark = useKeptPicksStore.getState().park(CHAT);
    keep(AUTO, FULL_ACCESS);
    chat.start();

    expect(chat.writes.map((write) => write.settings)).toEqual([ON_AUTO]);
    await answerWrite(chat.writes[0], ON_AUTO);

    expect(chat.state()).toBe("settled");
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");

    unpark();

    expect(readKeptPicks(CHAT)).toBeNull();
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
    keep({ agent: null, permissionMode: "full_access" }, ON_AUTO);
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
    keep(AUTO, FULL_ACCESS);
    chat.start();

    expect(chat.writes).toEqual([]);
    expect(chat.host.sent).toEqual([]);

    chat.host.showChat(busy);
    expect(chat.writes).toHaveLength(1);
  });
});

/** The host took the person's held message, pressed with these settings. */
function takeMessage(chat: Settling, settings: ChatRunSettings): void {
  useKeptPicksStore.getState().messageSent(CHAT, {
    messageId: "message-held",
    settings,
    answeredOver: chat.host.handle.store.getState().chat,
  });
}

const SONNET: ChatRunSettings = { ...FULL_ACCESS, model: "sonnet" };
const HELD_ROW = row("message-held", "user-1");

/** The chat after the held message started. */
function afterStart(settings: ChatRunSettings): MessageSessionChatView {
  return {
    ...view(settings),
    messages: [HELD_ROW],
    updatedAt: HELD_ROW.timestamp,
  };
}

describe("the person's held message, once the host has it", () => {
  it("puts Auto on the model of the message that started, and ends the pick once its turn is on Auto too", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    takeMessage(chat, SONNET);
    chat.host.acceptMessage(HELD_ROW);
    chat.start();

    expect(chat.writes.map((write) => write.settings)).toEqual([
      { ...SONNET, permissionMode: "auto" },
    ]);
    chat.host.changeTurn(running(SONNET, turn("turn-1", "claude")));
    expect(chat.state()).toBe("waits");
    await answerWrite(chat.writes[0], chat.writes[0].settings);
    expect(chat.state()).toBe("waits");
    const told = framesOf(chat.host, "activePermissionModeUpdate");
    chat.host.answerAction(
      told[0].clientActionId,
      "activePermissionModeUpdate",
      "accepted",
    );

    expect(chat.state()).toBe("settled");
    expect(readKeptPicks(CHAT)).toBeNull();
  });

  it("shows the started message's settings in the box", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    takeMessage(chat, SONNET);
    chat.start();

    chat.host.acceptMessage(HELD_ROW);

    expect(chat.host.handle.store.getState().currentComposerSettings).toEqual(
      SONNET,
    );
  });

  it("leaves the box on what the person picked in it before the message started", () => {
    const chat = settling(FULL_ACCESS);
    const haiku = { ...FULL_ACCESS, model: "haiku" };
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    takeMessage(chat, SONNET);
    chat.start();
    chat.host.handle.store.getState().setCurrentComposerSettings(haiku);

    chat.host.acceptMessage(HELD_ROW);

    expect(chat.host.handle.store.getState().currentComposerSettings).toEqual(
      haiku,
    );
  });

  it.each([
    {
      field: "agent" as const,
      own: FULL_ACCESS,
      pressed: SONNET,
      pick: {
        agent: { ...agentOf(FULL_ACCESS), model: "haiku" },
        permissionMode: null,
      },
    },
    {
      field: "permissionMode" as const,
      own: ON_AUTO,
      pressed: { ...ON_AUTO, permissionMode: "supervised" as const },
      pick: { agent: null, permissionMode: "full_access" as const },
    },
  ])(
    "keeps the $field picked after the press when the chat takes the message's",
    ({ field, own, pressed, pick }) => {
      const chat = settling(own);
      chat.host.showChat(view(own));
      keep(pick, own);
      takeMessage(chat, pressed);
      chat.start();

      chat.host.showChat(afterStart(pressed));

      expect(readKeptPicks(CHAT)?.[field]).toEqual(pick[field]);
    },
  );

  it("is done with a message that a later record of the chat comes without", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(view(ON_AUTO));
    keep(AUTO, ON_AUTO);
    takeMessage(chat, FULL_ACCESS);
    chat.start();
    expect(chat.state()).toBe("waits");

    chat.host.showChat(view(ON_AUTO));

    expect(chat.state()).toBe("settled");
    expect(readKeptPicks(CHAT)).toBeNull();
  });

  it("still waits for the message when the host starts another one on the same record", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(view(ON_AUTO));
    keep(AUTO, ON_AUTO);
    takeMessage(chat, FULL_ACCESS);
    chat.start();

    chat.host.startDelivery("message-other");

    expect(chat.state()).toBe("waits");
    expect(readKeptPicks(CHAT)?.sentMessage?.shownIn).toBeNull();
  });

  it("still waits for a message that is being prepared, though its row is there", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(view(ON_AUTO));
    keep(AUTO, ON_AUTO);
    takeMessage(chat, FULL_ACCESS);
    chat.start();

    chat.host.showChat({
      ...afterStart(ON_AUTO),
      messageDelivery: preparing("message-held"),
    });

    expect(readKeptPicks(CHAT)?.sentMessage?.shownIn).toBeNull();
  });

  it("is not done while the chat's opening message is being prepared", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat({
      ...view(ON_AUTO),
      messageDelivery: preparing("message-opening"),
    });
    keep(AUTO, ON_AUTO);
    chat.start();

    expect(chat.state()).toBe("waits");
    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");
  });
});

describe("somebody else's message that starts", () => {
  it("holds a refused write back until the next snapshot, and writes what that one says", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    chat.start();
    await answerWrite(chat.writes[0], null);
    const theirs = row("message-theirs", "user-2");

    chat.host.acceptMessage(theirs);
    chat.host.changeTurn(running(FULL_ACCESS, turn("turn-1", "claude")));
    expect(chat.writes).toHaveLength(1);
    expect(chat.state()).toBe("waits");

    chat.host.showChat({
      ...running(SONNET, turn("turn-1", "claude")),
      messages: [theirs],
      updatedAt: theirs.timestamp,
    });
    expect(chat.writes.slice(1).map((write) => write.settings)).toEqual([
      { ...SONNET, permissionMode: "auto" },
    ]);
  });

  it("writes again after a refused write once the person's new message has started", async () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    keep(AUTO, FULL_ACCESS);
    chat.start();
    await answerWrite(chat.writes[0], null);
    const mine = row("message-new", "user-1");

    chat.host.acceptMessage(mine);
    chat.host.showChat({
      ...view(FULL_ACCESS),
      messages: [mine],
      updatedAt: mine.timestamp,
    });

    expect(chat.writes.map((write) => write.settings)).toEqual([
      ON_AUTO,
      ON_AUTO,
    ]);
  });

  it("holds nothing up when the first record already has its row", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat({
      ...view(ON_AUTO),
      messages: [row("message-theirs", "user-2")],
    });
    keep(AUTO, ON_AUTO);
    chat.start();

    expect(chat.state()).toBe("settled");
  });
});

describe("kept picks the chat has moved past", () => {
  it("keeps the model picked again while a message held with another one waits", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat(view(FULL_ACCESS));
    holdMessage();
    keep({ agent: agentOf(FULL_ACCESS), permissionMode: null }, FULL_ACCESS);
    chat.start();

    expect(readKeptPicks(CHAT)?.agent).toEqual(agentOf(FULL_ACCESS));
  });

  it("ends a kept model when the chat was given a third one", () => {
    const chat = settling(SONNET);
    chat.host.showChat(view(SONNET));
    keep({ agent: agentOf(ON_CODEX), permissionMode: null }, FULL_ACCESS);
    chat.start();

    expect(readKeptPicks(CHAT)).toBeNull();
  });

  it("ends a kept Full access when the chat was given another mode, and sends nothing", () => {
    const chat = settling(ON_AUTO);
    chat.host.showChat(view(ON_AUTO));
    keep(
      { agent: null, permissionMode: "full_access" },
      { ...FULL_ACCESS, permissionMode: "supervised" },
    );
    chat.start();

    expect(readKeptPicks(CHAT)).toBeNull();
    expect(chat.writes).toEqual([]);
    expect(chat.host.sent).toEqual([]);
  });

  it("keeps the second of two picks when the chat still has what it had at that one", () => {
    const chat = settling(SONNET);
    chat.host.showChat(view(SONNET));
    const haiku = { ...agentOf(FULL_ACCESS), model: "haiku" };
    keep({ agent: haiku, permissionMode: null }, FULL_ACCESS);
    keep({ agent: agentOf(ON_CODEX), permissionMode: null }, SONNET);
    chat.start();

    expect(readKeptPicks(CHAT)?.agent).toEqual(agentOf(ON_CODEX));
  });
});

describe("a chat the person has lost", () => {
  it.each([
    "CHAT_NOT_VISIBLE",
    "EPIC_NOT_FOUND",
    "CHAT_STORE_UNUSABLE",
    CHAT_SET_ASIDE_CODE,
  ])("drops everything kept when the host refuses it with %s", (code) => {
    const chat = settling(FULL_ACCESS);
    keep(AUTO, FULL_ACCESS);
    takeMessage(chat, FULL_ACCESS);
    chat.start();

    chat.host.refuse(code);

    expect(readKeptPicks(CHAT)).toBeNull();
    expect(chat.state()).toBe("settled");
  });

  it("keeps everything through a refusal that can pass", () => {
    const chat = settling(FULL_ACCESS);
    keep(AUTO, FULL_ACCESS);
    takeMessage(chat, FULL_ACCESS);
    chat.start();

    chat.host.refuse("EPIC_ACCESS_DENIED");

    expect(readKeptPicks(CHAT)?.permissionMode).toBe("auto");
    expect(readKeptPicks(CHAT)?.sentMessage?.messageId).toBe("message-held");
  });

  it("drops everything kept when the person can now only read it", () => {
    const chat = settling(FULL_ACCESS);
    chat.host.showChat({ ...view(FULL_ACCESS), canAct: false });
    keep(AUTO, FULL_ACCESS);
    takeMessage(chat, FULL_ACCESS);
    chat.start();

    expect(readKeptPicks(CHAT)).toBeNull();
  });
});

function preparing(
  messageId: string,
): MessageSessionChatView["messageDelivery"] {
  return {
    messageId,
    revision: 1,
    worktreeIntent: null,
    state: { phase: "pending" },
  };
}
