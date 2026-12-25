import { create } from "zustand";
import {
  couldntResumeLine,
  couldntStartLine,
  STARTING_SANDBOX,
  STEP_OPENING_TERMINAL,
} from "@/lib/sandboxes/sandbox-strings";
import type { ComputerClient, Task } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import { call, linkOf, type Remote } from "../../../live/directory/rpc";
import { onAccountLeft } from "../../auth/account-scope";
import { toast } from "../../parts";
import {
  createSandbox,
  type SandboxChoice,
  SandboxStartError,
  type StartOptions,
  wakeSandbox,
} from "../../tools/sandbox";
import { scopeOf, terminalAuthority } from "../../tools/terminal/authority";
import { likelyGrid } from "../../tools/terminal/session";
import type { TerminalTarget } from "../../tools/terminal/TerminalScreen";
import { tellCreated } from "../home/sandbox-starts";

/** A sandbox that has to be made or woken before a terminal can open on it. */
export type TerminalSandbox =
  | { readonly kind: "new"; readonly choice: SandboxChoice }
  | {
      readonly kind: "resting";
      readonly hostId: string;
      readonly name: string;
    };

export interface TerminalStart {
  readonly name: string;
  readonly label: string;
  readonly startedAt: number;
}

interface Starts {
  readonly running: Readonly<Partial<Record<string, TerminalStart>>>;
  /** Why the last start ended without its terminal. */
  readonly stopped: Readonly<Partial<Record<string, string>>>;
}

/** One start at a time for each task, and one for the start page. */
export const useTerminalStarts = create<Starts>(() => ({
  running: {},
  stopped: {},
}));
onAccountLeft(() => useTerminalStarts.setState({ stopped: {} }));

export function startKey(task: Task | null): string {
  return task?.id ?? "";
}

interface Run {
  readonly controller: AbortController;
  readonly sandbox: TerminalSandbox;
}
const runs = new Map<string, Run>();

/**
 * What a choice has already asked for. A second press uses it again, so an
 * answer that got lost never makes a second sandbox.
 */
const asked = new WeakMap<
  SandboxChoice,
  { readonly requestId: string; readonly hostId: string | null }
>();

type Open = (target: TerminalTarget) => void;
const watchers = new Map<string, Open>();

/** Opens the terminal by itself while the form is on screen. */
export function watchStart(key: string, open: Open): () => void {
  watchers.set(key, open);
  return () => {
    if (watchers.get(key) === open) watchers.delete(key);
  };
}

export function forgetStopped(key: string): void {
  useTerminalStarts.setState(({ stopped }) => ({
    stopped: { ...stopped, [key]: undefined },
  }));
}

/** Starts the sandbox, then a terminal in its own folder. */
export function startTerminal({
  computer,
  task,
  sandbox,
  open,
}: {
  computer: ComputerClient;
  task: Task | null;
  sandbox: TerminalSandbox;
  open: Open;
}): void {
  const key = startKey(task);
  const account = computer.accountReads;
  if (account === undefined || runs.has(key)) return;
  const name = sandbox.kind === "new" ? sandbox.choice.name : sandbox.name;
  const run: Run = { controller: new AbortController(), sandbox };
  const signal = AbortSignal.any([run.controller.signal, account.signal]);
  const show = (label: string, startedAt: number) =>
    useTerminalStarts.setState(({ running }) => ({
      running: { ...running, [key]: { name, label, startedAt } },
    }));
  const end = (reason: string | null) => {
    if (runs.get(key) !== run) return;
    runs.delete(key);
    useTerminalStarts.setState(({ running, stopped }) => ({
      running: { ...running, [key]: undefined },
      stopped: { ...stopped, [key]: reason ?? undefined },
    }));
  };
  runs.set(key, run);
  forgetStopped(key);
  show(STARTING_SANDBOX, Date.now());
  signal.addEventListener("abort", () => end(null));

  let startedAt = Date.now();
  const options: StartOptions = {
    signal,
    onProgress: (progress) => {
      ({ startedAt } = progress);
      show(progress.label, startedAt);
    },
  };
  void (
    sandbox.kind === "new"
      ? make(computer, sandbox.choice, task, options)
      : wakeSandbox(computer, sandbox.hostId, options)
  )
    .then((client) => {
      signal.throwIfAborted();
      show(STEP_OPENING_TERMINAL, startedAt);
      return openOn(linkOf(client), task, signal);
    })
    .then(
      (target) => {
        if (signal.aborted) return;
        end(null);
        const watcher = watchers.get(key);
        if (watcher !== undefined) return watcher(target);
        toast({
          message: `Your terminal is open on ${name}.`,
          action: { label: "Show", onPress: () => open(target) },
        });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const reason =
          error instanceof SandboxStartError
            ? error.message
            : sandbox.kind === "new"
              ? couldntStartLine(name)
              : couldntResumeLine(name);
        if (!watchers.has(key)) toast({ message: reason, tone: "error" });
        end(reason);
      },
    );
}

async function make(
  computer: ComputerClient,
  choice: SandboxChoice,
  task: Task | null,
  options: StartOptions,
): Promise<ComputerClient> {
  const before = asked.get(choice);
  if (before !== undefined && before.hostId !== null)
    return wakeSandbox(computer, before.hostId, options);
  const requestId = before?.requestId ?? globalThis.crypto.randomUUID();
  asked.set(choice, { requestId, hostId: null });
  try {
    return await createSandbox(computer, choice, requestId, {
      ...options,
      taskId: task?.id ?? null,
      onCreated: (hostId) => {
        asked.set(choice, { requestId, hostId });
        void hostDirectory(computer).refresh();
        if (options.signal.aborted && !computer.accountReads?.signal.aborted)
          tellCreated(choice.name);
      },
    });
  } catch (error) {
    if (error instanceof SandboxStartError && error.needsFreshRequest)
      asked.delete(choice);
    throw error;
  }
}

async function openOn(
  remote: Remote,
  task: Task | null,
  signal: AbortSignal,
): Promise<TerminalTarget> {
  const cwd =
    task === null
      ? (
          await call(
            remote,
            "terminal.list",
            { scope: { kind: "independent" } },
            signal,
          )
        ).homeCwd
      : (
          await call(
            remote,
            "worktree.listBindingsForEpic",
            { epicId: task.id, purpose: "directory" },
            signal,
          )
        ).folderlessCwd;
  signal.throwIfAborted();
  if (!cwd)
    throw new SandboxStartError(
      "Couldn’t resolve terminal directory.",
      null,
      false,
    );
  return {
    hostId: remote.hostId,
    terminalId: terminalAuthority(remote, scopeOf(task)).create(
      cwd,
      likelyGrid(),
    ),
    durable: true,
    title: "New Terminal",
  };
}

/** Stops waiting. A sandbox that was made stays, and is said to. */
export function cancelTerminal(key: string): void {
  const run = runs.get(key);
  if (run === undefined) return;
  const { sandbox, controller } = run;
  if (
    sandbox.kind === "new" &&
    (asked.get(sandbox.choice)?.hostId ?? null) !== null
  )
    tellCreated(sandbox.choice.name);
  controller.abort();
}
