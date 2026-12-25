import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { create } from "zustand";
import {
  couldntResumeLine,
  couldntStartLine,
  STARTING_SANDBOX,
  STEP_DELIVERING,
} from "@/lib/sandboxes/sandbox-strings";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import type { ComposerMessage } from "../../chat/composer/Composer";
import { onAccountLeft } from "../../auth/account-scope";
import { toast } from "../../parts";
import {
  createSandbox,
  SandboxStartError,
  wakeSandbox,
  type StartOptions,
} from "../../tools/sandbox";
import {
  dropNewSandbox,
  keepNewSandbox,
  readNewSandbox,
} from "../computers/new-sandbox";
import { CreateRefused } from "../creation";
import { FileNotGiven, giveFiles } from "./files";
import type { Landed } from "./landed";
import { sendDraft } from "./send";
import { waitingSends } from "./waiting";

/** A sandbox being made or woken for a draft. It goes on when the page closes. */
export interface SandboxStart {
  readonly draftId: string;
  readonly computer: ComputerClient;
  readonly name: string;
  /** What is sent once the sandbox is up. Null only starts it. */
  readonly message: ComposerMessage | null;
  readonly label: string;
  readonly startedAt: number;
  /** The sandbox, once work can start on it. */
  readonly client: ComputerClient | null;
  /** The message has left, so it can no longer be cancelled. */
  readonly sending: boolean;
}

interface Starts {
  readonly running: Readonly<Partial<Record<string, SandboxStart>>>;
  /** Why a draft's last start ended without its message. */
  readonly stopped: Readonly<Partial<Record<string, string>>>;
}

export const useSandboxStarts = create<Starts>(() => ({
  running: {},
  stopped: {},
}));
onAccountLeft(() => useSandboxStarts.setState({ stopped: {} }));

interface Handle {
  readonly cancel: () => void;
  readonly settle: (taken: boolean) => void;
}
const handles = new Map<string, Handle>();

function change(draftId: string, next: Partial<SandboxStart>) {
  useSandboxStarts.setState(({ running }) => {
    const start = running[draftId];
    return start === undefined
      ? {}
      : { running: { ...running, [draftId]: { ...start, ...next } } };
  });
}

function finish(draftId: string, taken: boolean, reason: string | null) {
  const handle = handles.get(draftId);
  if (handle === undefined) return;
  handles.delete(draftId);
  waitingSends.drop(draftId);
  useSandboxStarts.setState(({ running, stopped }) => ({
    running: without(running, draftId),
    stopped:
      reason === null
        ? without(stopped, draftId)
        : { ...stopped, [draftId]: reason },
  }));
  handle.settle(taken);
}

function without<Row>(
  rows: Readonly<Partial<Record<string, Row>>>,
  key: string,
): Readonly<Partial<Record<string, Row>>> {
  const next = { ...rows };
  delete next[key];
  return next;
}

/**
 * Starts the sandbox a draft runs on, then sends `message` there. `hostId`
 * null makes the draft's new sandbox. True once the message was taken.
 */
export function startSandbox({
  computer,
  draftId,
  hostId,
  name,
  message,
}: {
  computer: ComputerClient;
  draftId: string;
  hostId: string | null;
  name: string;
  message: ComposerMessage | null;
}): Promise<boolean> {
  const account = computer.accountReads;
  if (account === undefined || handles.has(draftId))
    return Promise.resolve(false);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, account.signal]);
  return new Promise((settle) => {
    const handle: Handle = { cancel: () => controller.abort(), settle };
    handles.set(draftId, handle);
    if (message !== null && computer.remote !== null)
      waitingSends.set(draftId, {
        userId: computer.remote.userId,
        hostId,
        name,
        typed: message.typed,
        settings: message.settings,
        pressedAt: Date.now(),
      });
    // The draft may have a newer start by the time this one's calls return.
    signal.addEventListener("abort", () => {
      if (handles.get(draftId) === handle) finish(draftId, false, null);
    });
    useSandboxStarts.setState(({ running, stopped }) => ({
      running: {
        ...running,
        [draftId]: {
          draftId,
          computer,
          name,
          message,
          label: STARTING_SANDBOX,
          startedAt: Date.now(),
          client: null,
          sending: false,
        },
      },
      stopped: without(stopped, draftId),
    }));
    const options: StartOptions = {
      signal,
      onProgress: ({ label, startedAt }) =>
        change(draftId, { label, startedAt }),
    };
    void (
      hostId === null
        ? make(computer, draftId, options)
        : wakeSandbox(computer, hostId, options)
    )
      .then(async (client) => {
        if (message !== null && client.remote !== null)
          await giveFiles(client.remote, message.typed, signal);
        return client;
      })
      .then(
        (client) => {
          if (signal.aborted) return;
          if (message === null) finish(draftId, false, null);
          else change(draftId, { client, label: STEP_DELIVERING });
        },
        (error: unknown) => {
          if (signal.aborted) return;
          finish(
            draftId,
            false,
            error instanceof SandboxStartError || error instanceof FileNotGiven
              ? error.message
              : hostId === null
                ? couldntStartLine(name)
                : couldntResumeLine(name),
          );
        },
      );
  });
}

async function make(
  computer: ComputerClient,
  draftId: string,
  options: StartOptions,
): Promise<ComputerClient> {
  const pick = readNewSandbox(draftId);
  if (pick === null) throw new Error("No sandbox was chosen.");
  const requestId = pick.requestId ?? globalThis.crypto.randomUUID();
  keepNewSandbox(draftId, { ...pick, requestId });
  try {
    const client = await createSandbox(computer, pick.choice, requestId, {
      ...options,
      // The task does not exist yet.
      taskId: null,
      onCreated: (hostId) => {
        void hostDirectory(computer).refresh();
        if (options.signal.aborted && !computer.accountReads?.signal.aborted)
          tellCreated(pick.choice.name);
        // The person may have chosen another computer since.
        if (readNewSandbox(draftId)?.requestId !== requestId) return;
        keepNewSandbox(draftId, { ...pick, requestId, hostId });
      },
    });
    // Its folders are its own: a new sandbox has none.
    useLandingDraftStore
      .getState()
      .restoreDraftWorkspaceForHost(draftId, client.remote?.hostId ?? null);
    return client;
  } catch (error) {
    if (
      error instanceof SandboxStartError &&
      error.needsFreshRequest &&
      readNewSandbox(draftId)?.requestId === requestId
    )
      keepNewSandbox(draftId, { ...pick, requestId: null, hostId: null });
    throw error;
  }
}

/** A sandbox costs money while awake, so one that outlives a cancel is said. */
export function tellCreated(name: string) {
  toast({
    message: `${name} was created before you cancelled. It is billed while awake. Suspend or destroy it in Settings.`,
  });
}

/** Gives the message back to its draft. A sandbox that was made stays. */
export function cancelStart(draftId: string) {
  const start = useSandboxStarts.getState().running[draftId];
  if (start === undefined || start.sending) return;
  if ((readNewSandbox(draftId)?.hostId ?? null) !== null)
    tellCreated(start.name);
  handles.get(draftId)?.cancel();
}

/** Ends a start whose sandbox is up but cannot take the message. */
export function stopStart(draftId: string, reason: string) {
  finish(draftId, false, reason);
}

/** Sends a start's message. Null when nothing was made, or nothing answered. */
export async function deliver(
  draftId: string,
  run: {
    readonly settings: ChatRunSettings;
    readonly remembered: ChatRunSettings;
  },
  teamId: string | null,
): Promise<Landed | null> {
  const start = useSandboxStarts.getState().running[draftId];
  if (start === undefined || start.sending || start.message === null)
    return null;
  const remote = start.client?.remote ?? null;
  if (remote === null) return null;
  change(draftId, { sending: true });
  waitingSends.drop(draftId);
  try {
    const landed = await sendDraft({
      ...start.message,
      computer: start.computer,
      ...run,
      remote,
      draftId,
      teamId,
      slot: null,
    });
    dropNewSandbox(draftId);
    finish(draftId, true, null);
    return landed;
  } catch (error) {
    finish(
      draftId,
      false,
      error instanceof CreateRefused ? error.message : "Couldn't create task.",
    );
    return null;
  }
}
