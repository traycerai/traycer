import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { create } from "zustand";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  couldntResumeLine,
  returnedSandboxMessageLine,
  STARTING_SANDBOX,
  STEP_DELIVERING,
} from "@/lib/sandboxes/sandbox-strings";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import { onAccountLeft } from "../../auth/account-scope";
import type { ComposerMessage } from "../../chat/composer/Composer";
import { ImageMissing } from "../../chat/composer/uploads";
import { SandboxStartError, wakeSandbox } from "../../tools/sandbox";
import { KeptByDraft } from "../drafts/kept";
import { FileNotGiven, giveFiles } from "../home/files";
import { deliver } from "./deliver";
import { rebuildMessage, RESUME_MS } from "./rebuild";

/** A chat on a sandbox that has to be started before the chat takes anything. */
export interface SleepingChat {
  readonly taskId: string;
  readonly chatId: string;
  readonly kind: ChatTitleKind;
  readonly hostId: string;
  /** What the sandbox is called. */
  readonly name: string;
}

/** A message on its way, kept on the phone so it still goes after a restart. */
interface HeldMessage extends SleepingChat {
  readonly userId: string;
  readonly typed: JsonContent;
  readonly settings: ChatRunSettings;
  readonly messageId: string;
  readonly clientActionId: string;
  readonly pressedAt: number;
}

export interface WakingChat {
  readonly label: string;
  readonly startedAt: number;
  /** A message goes out once the sandbox is awake. */
  readonly holding: boolean;
  /** The message has left, so it can no longer be cancelled. */
  readonly sending: boolean;
}

interface Waking {
  readonly running: Readonly<Partial<Record<string, WakingChat>>>;
  /** Why a chat's last start ended without its message, or without a start. */
  readonly stopped: Readonly<Partial<Record<string, StoppedChat>>>;
}

export interface StoppedChat {
  readonly taskId: string;
  readonly chatId: string;
  readonly reason: string;
}

export const useWaking = create<Waking>(() => ({ running: {}, stopped: {} }));
onAccountLeft(() => useWaking.setState({ stopped: {} }));

interface Run {
  readonly cancel: () => void;
  /** Null for a message found again after a restart: it is built once more. */
  content: JsonContent | null;
}

// Two people can each have one waiting for the same shared chat.
const held = new KeptByDraft<HeldMessage>("lab.resting.");
const heldKey = (
  userId: string,
  chat: Pick<SleepingChat, "taskId" | "chatId">,
): string => `${userId}\n${sleepingKey(chat)}`;
const runs = new Map<string, Run>();

export function sleepingKey(
  chat: Pick<SleepingChat, "taskId" | "chatId">,
): string {
  return chatDraftKey({ epicId: chat.taskId, chatId: chat.chatId });
}

/**
 * Starts the chat's sandbox, then sends `message` there. Null only starts it.
 * False when it was not taken: a message is waiting already.
 */
export function wakeChat(
  computer: ComputerClient,
  chat: SleepingChat,
  message: ComposerMessage | null,
): boolean {
  const { remote } = computer;
  const key = sleepingKey(chat);
  if (remote === null || computer.accountReads === undefined) return false;
  if (message !== null) {
    const place = heldKey(remote.userId, chat);
    if (held.get(place) !== null) return false;
    held.set(place, {
      ...chat,
      userId: remote.userId,
      typed: message.typed,
      settings: message.settings,
      messageId: globalThis.crypto.randomUUID(),
      clientActionId: globalThis.crypto.randomUUID(),
      pressedAt: Date.now(),
    });
  }
  const running = runs.get(key);
  if (running === undefined) {
    void run(computer, chat, message?.content ?? null);
  } else if (message !== null) {
    running.content = message.content;
    change(key, { holding: true });
  }
  return true;
}

/** Stops waiting, and gives the message back to its field. */
export function cancelWaking(chat: Pick<SleepingChat, "taskId" | "chatId">) {
  const key = sleepingKey(chat);
  if (useWaking.getState().running[key]?.sending === false)
    runs.get(key)?.cancel();
}

/** Forgets why a start ended, once the person has read it. */
export function dismissStopped(key: string) {
  useWaking.setState(({ stopped }) =>
    stopped[key] === undefined ? {} : { stopped: without(stopped, key) },
  );
}

/** Goes on with the messages that were waiting when the app closed. */
export function resumeHeld(computer: ComputerClient) {
  const { remote } = computer;
  if (remote === null || computer.accountReads === undefined) return;
  for (const [place, message] of held.entries()) {
    const key = sleepingKey(message);
    if (message.userId !== remote.userId || runs.has(key)) continue;
    if (Date.now() - message.pressedAt < RESUME_MS)
      void run(computer, message, null);
    else {
      giveBack(place);
      stop(key, message, returnedSandboxMessageLine(false));
    }
  }
}

async function run(
  computer: ComputerClient,
  chat: SleepingChat,
  content: JsonContent | null,
) {
  const { accountReads, remote } = computer;
  if (accountReads === undefined || remote === null) return;
  const key = sleepingKey(chat);
  const place = heldKey(remote.userId, chat);
  const person = new AbortController();
  // Without its computer the message stays held, and the next one goes on.
  const signal = AbortSignal.any([
    person.signal,
    accountReads.signal,
    remote.signal,
  ]);
  const own: Run = { cancel: () => person.abort(), content };
  runs.set(key, own);
  useWaking.setState(({ running, stopped }) => ({
    running: {
      ...running,
      [key]: {
        label: STARTING_SANDBOX,
        startedAt: Date.now(),
        holding: held.get(place) !== null,
        sending: false,
      },
    },
    stopped: without(stopped, key),
  }));
  let reason: string | null = null;
  let returned = false;
  try {
    const client = await wakeSandbox(computer, chat.hostId, {
      signal,
      onProgress: ({ label, startedAt }) => change(key, { label, startedAt }),
    });
    void hostDirectory(computer).refresh();
    const message = held.get(place);
    if (message !== null) {
      change(key, { label: STEP_DELIVERING });
      reason = await send(client, message, own, signal);
      returned = reason !== null;
      if (reason === null) held.drop(place);
    }
  } catch (error) {
    returned = !signal.aborted || person.signal.aborted;
    if (!signal.aborted)
      reason =
        error instanceof SandboxStartError ||
        error instanceof ImageMissing ||
        error instanceof FileNotGiven
          ? error.message
          : couldntResumeLine(chat.name);
  }
  runs.delete(key);
  useWaking.setState(({ running }) => ({ running: without(running, key) }));
  if (returned) giveBack(place);
  if (reason !== null) stop(key, chat, reason);
}

async function send(
  client: ComputerClient,
  message: HeldMessage,
  own: Run,
  signal: AbortSignal,
): Promise<string | null> {
  if (client.remote !== null)
    await giveFiles(client.remote, message.typed, signal);
  const content =
    own.content ?? (await rebuildMessage(message.typed, client.remote));
  signal.throwIfAborted();
  const thread = client.open(message.taskId, message.chatId);
  try {
    return await deliver({
      session: thread.session,
      message,
      content,
      name: message.name,
      signal,
      onSending: () => change(sleepingKey(message), { sending: true }),
    });
  } finally {
    thread.close();
  }
}

/** Puts a held message back in its field, before anything typed since. */
function giveBack(place: string) {
  const message = held.get(place);
  if (message === null) return;
  held.drop(place);
  const address = { epicId: message.taskId, chatId: message.chatId };
  const { content } = readComposerDraftSnapshot(address);
  useComposerDraftStore.getState().replaceDraft(
    address,
    isEmptyLandingDraftContent(content)
      ? message.typed
      : {
          type: "doc",
          content: [
            ...(message.typed.content ?? []),
            ...(content.content ?? []),
          ],
        },
    null,
  );
}

function change(key: string, next: Partial<WakingChat>) {
  useWaking.setState(({ running }) => {
    const now = running[key];
    return now === undefined
      ? {}
      : { running: { ...running, [key]: { ...now, ...next } } };
  });
}

function stop(
  key: string,
  { taskId, chatId }: Pick<SleepingChat, "taskId" | "chatId">,
  reason: string,
) {
  useWaking.setState(({ stopped }) => ({
    stopped: { ...stopped, [key]: { taskId, chatId, reason } },
  }));
}

function without<Row>(
  rows: Readonly<Partial<Record<string, Row>>>,
  key: string,
): Readonly<Partial<Record<string, Row>>> {
  const next = { ...rows };
  delete next[key];
  return next;
}
