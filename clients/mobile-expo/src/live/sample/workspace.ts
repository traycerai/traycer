import type { Message as TranscriptRecord } from "@traycer/protocol/persistence/epic/messages";
import type { Account, Chat, Client, ComputerClient, Task } from "../../client";
import { AccountError } from "../account-error";
import type { Remote } from "../directory/rpc";
import { nameChatKind } from "../reference/chat-title-kinds";
import { endChats, type ChatLine } from "../sessions";
import { openThread } from "../thread";
import { chatStreams } from "./chat-feed";
import {
  createSampleChat,
  type SampleChat,
  type SampleReply,
} from "./chat-host";
import { sampleAreas, type SampleWorld } from "./host/areas";
import type { SampleAnswers } from "./host/answers";
import { openSampleRemote } from "./host/remote";
import {
  openSampleStream,
  type SampleStreamHost,
  type SampleStreams,
} from "./host/streams";
import { sampleEnvironments, sampleHostId, sampleHosts } from "./hosts";
import {
  botMessage,
  paragraphs,
  personRecord,
  sampleUserId,
  turnRecord,
} from "./records";
import { nothingOpen, type SampleOpen } from "./waits";

export interface SampleChatPlan {
  readonly chat: Chat;
  history(): readonly TranscriptRecord[];
  readonly reply: SampleReply;
  readonly open: SampleOpen;
}

export interface SampleWorkspace {
  readonly tasks: readonly Task[];
  /** Read when the task is first opened. */
  chats(taskId: string): readonly SampleChatPlan[];
  /** How an agent the person adds here answers. */
  readonly reply: SampleReply;
  readonly delayMs: number;
}

const kindNames = { bot: "bot", thread: "thread", worker: "agent" } as const;
const greeting =
  "This is a sample conversation. You can explore this task and try the composer here.";

/** Signs in to a workspace that lives in memory. Nothing in it leaves the phone. */
export function sampleClient(
  opensAtStart: boolean,
  workspace: () => SampleWorkspace,
): Client {
  return {
    opensAtStart,
    restore: () => Promise.resolve(null),
    signIn: () => Promise.resolve(openSample(workspace(), opensAtStart)),
  };
}

function openSample(workspace: SampleWorkspace, full: boolean): Account {
  const tasks = [...workspace.tasks];
  const plans = new Map<string, SampleChatPlan[]>();
  const served = new Map<string, SampleChat>();

  function plansOf(taskId: string): SampleChatPlan[] {
    const known = plans.get(taskId);
    if (known !== undefined) return known;
    const read = [...workspace.chats(taskId)];
    plans.set(taskId, read);
    for (const { chat } of read) nameKind(taskId, chat);
    return read;
  }
  function nameKind(taskId: string, chat: Chat): void {
    if (chat.kind !== undefined)
      nameChatKind(taskId, chat.id, kindNames[chat.kind]);
  }
  function serve(epicId: string, chatId: string): SampleChat | null {
    const key = `${epicId}\n${chatId}`;
    const known = served.get(key);
    if (known !== undefined) return known;
    const plan = plansOf(epicId).find(({ chat }) => chat.id === chatId);
    if (plan === undefined) return null;
    const chat = createSampleChat({
      epicId,
      chatId,
      hostId: sampleHostId,
      title: plan.chat.title,
      kind: kindNames[plan.chat.kind ?? "bot"],
      createdAt: plan.chat.createdAt ?? 0,
      history: () => plan.history(),
      reply: plan.reply,
      open: plan.open,
      shells: shells ?? null,
    });
    served.set(key, chat);
    return chat;
  }

  const world: SampleWorld = {
    userId: sampleUserId,
    hosts: sampleHosts(),
    environments: sampleEnvironments,
    full,
  };
  const areas = sampleAreas.map((area) => area(world));
  const shells = areas.find((area) => area.shells !== undefined)?.shells;
  const answers = areas.reduce<SampleAnswers>(
    (all, area) => ({ ...all, ...area.answers }),
    {},
  );
  const streams = areas.reduce<SampleStreams>(
    (all, area) => ({ ...all, ...area.streams }),
    chatStreams(serve),
  );
  const { delayMs } = workspace;

  /** Every chat lives on the sample's first computer, whoever shows it. */
  const chatHost: SampleStreamHost = {
    hostId: sampleHostId,
    userId: sampleUserId,
    streams,
    delayMs,
  };
  const line: ChatLine = {
    hostId: sampleHostId,
    servingHostId: sampleHostId,
    userId: sampleUserId,
    scopeKey: sampleHostId,
    openStream() {
      const wsStreamClient = openSampleStream(chatHost);
      return {
        wsStreamClient,
        close: () => wsStreamClient.close("chat-closed"),
      };
    },
    onAuthError: () => undefined,
    locateRow: (epicId, chatId, target) =>
      Promise.resolve(
        serve(epicId, chatId)?.locate(target) ?? { found: false },
      ),
  };

  const links = new Map<string, { readonly remote: Remote; close(): void }>();
  function linkTo(hostId: string): Remote {
    const known = links.get(hostId);
    if (known !== undefined) return known.remote;
    const link = openSampleRemote({
      hostId,
      userId: sampleUserId,
      answers,
      streamClient: openSampleStream({ ...chatHost, hostId }),
      delayMs,
    });
    links.set(hostId, link);
    return link.remote;
  }

  /** Each of the sample's computers, once. They end with the sign-in. */
  const computers = new Map<string, ComputerClient>();
  function computerOf(hostId: string): Promise<ComputerClient> {
    const known = computers.get(hostId);
    if (known !== undefined) return Promise.resolve(known);
    const row = world.hosts.find((host) => host.hostId === hostId);
    if (row?.status.connectivity !== "connectable")
      return Promise.reject(
        new AccountError(
          "unavailable",
          "That computer is no longer available.",
        ),
      );
    const computer = computerOver(hostId, row.displayName ?? hostId);
    computers.set(hostId, computer);
    return Promise.resolve(computer);
  }

  const computerOver = (hostId: string, name: string): ComputerClient => ({
    name,
    remote: null,
    simulated: linkTo(hostId),
    account: null,
    pool: () => null,
    peer: computerOf,
    async borrow(id) {
      return { computer: await computerOf(id), release: () => undefined };
    },
    tasks: () => Promise.resolve([...tasks]),
    chats: (taskId) => Promise.resolve(plansOf(taskId).map(({ chat }) => chat)),
    copies: () => null,
    open: (taskId, chatId) => openThread(line, taskId, chatId, () => undefined),
    dispose: () => undefined,
    editSample(taskId, chat) {
      const own = plansOf(taskId);
      const at = own.findIndex((plan) => plan.chat.id === chat.id);
      if (at !== -1) own[at] = { ...own[at], chat };
      nameKind(taskId, chat);
    },
    addSample(task, chat, initial) {
      const now = Date.now();
      const known = tasks.findIndex(({ id }) => id === task.id);
      if (known === -1) tasks.unshift({ ...task, updatedAt: now });
      else tasks[known] = { ...tasks[known], updatedAt: now };
      if (chat === null) return;
      const own = plansOf(task.id);
      own.unshift({
        chat,
        history: () => (initial === "" ? [] : opening(chat.id, now, initial)),
        reply: workspace.reply,
        open: nothingOpen,
      });
      nameKind(task.id, chat);
    },
  });

  return {
    userId: null,
    computers: () =>
      Promise.resolve(
        world.hosts.flatMap((host) =>
          host.owner?.kind === "user" && host.kind === "personal"
            ? [
                {
                  hostId: host.hostId,
                  name: host.displayName ?? host.hostId,
                  connectable: host.status.connectivity === "connectable",
                },
              ]
            : [],
        ),
      ),
    connect: computerOf,
    cloud: () => null,
    signOut() {
      endChats();
      for (const chat of served.values()) chat.dispose();
      served.clear();
      for (const link of links.values()) link.close();
      links.clear();
      computers.clear();
      return Promise.resolve();
    },
  };
}

function opening(
  chatId: string,
  at: number,
  prompt: string,
): readonly TranscriptRecord[] {
  const turnId = `${chatId}:opening`;
  return [
    personRecord(`${turnId}:prompt`, at, paragraphs(prompt)),
    turnRecord(turnId, at, at + 1000, [
      botMessage(`${turnId}:reply`, at + 1000, greeting),
    ]),
  ];
}
