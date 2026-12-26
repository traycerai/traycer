import { sandboxCapacityWait } from "@traycer-clients/shared/host-client/sandbox-control";
import { WAITING_FOR_CAPACITY } from "@/lib/sandboxes/sandbox-strings";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  hostSandboxStateWord,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { TaskSandboxEndedHost } from "@/hooks/epic/use-task-sandbox-end";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import {
  sandboxFailedChatLine,
  sandboxReleasedChatLine,
} from "@/lib/sandboxes/sandbox-row-lines";
import { taskSandboxEndLine } from "@/lib/sandboxes/task-sandbox-end";

/** A sandbox between states, or destroyed before the task records its end. */
export type SandboxMovingState =
  | "creating"
  | "resuming"
  | "starting"
  | "suspending"
  | "stopping"
  | "destroying"
  | "destroyed";

/**
 * A chat's host as a sandbox, by one precedence: the task's end record, then
 * a listed row's known state, then a move, then a sandbox something names.
 *
 * - `none` - a host nothing names as a sandbox (the task, the directory and
 *   the viewer's sandbox list), or an awake sandbox this device reaches.
 * - `resting` - suspended, stopped or frozen. `configuration` is `null` until
 *   the team configuration it bills under resolves.
 * - `moving` - between two states, or destroyed before the task records the
 *   end. `configuration` as in `resting`.
 * - `connecting` - awake as far as the list says, and this chat waits for its
 *   own host's copy: after a wake, or while the list is read again because the
 *   connection dropped. `late` once that takes too long. `otherwise` is the
 *   state for whoever cannot wait in a message box.
 * - `pending` - a sandbox the task or the directory names, its state not
 *   known here.
 */
export type ChatSandboxState =
  | { readonly kind: "none" }
  | { readonly kind: "pending"; readonly name: string }
  | {
      readonly kind: "moving";
      readonly sandbox: SandboxSummary;
      readonly state: SandboxMovingState;
      readonly configuration: StageConfiguration | null;
    }
  | {
      readonly kind: "connecting";
      readonly sandbox: SandboxSummary;
      readonly configuration: StageConfiguration | null;
      readonly late: boolean;
      /** When the directory last saw it, epoch ms; `null` when it never has. */
      readonly lastSeenAt: number | null;
      readonly otherwise: ChatSandboxState;
    }
  | { readonly kind: "failed"; readonly sandbox: SandboxSummary }
  | { readonly kind: "released"; readonly sandbox: SandboxSummary }
  | { readonly kind: "destroyed"; readonly ended: TaskSandboxEndedHost }
  | {
      readonly kind: "resting";
      readonly sandbox: SandboxSummary;
      readonly configuration: StageConfiguration | null;
    }
  | {
      readonly kind: "unreachable";
      readonly sandbox: SandboxSummary;
      readonly configuration: StageConfiguration | null;
      /** When the directory last saw it, epoch ms; `null` when it never has. */
      readonly lastSeenAt: number | null;
    };

/**
 * A suspended, stopped or frozen sandbox whose configuration is known: the
 * next message wakes it, billed there.
 */
export type RestingChatSandbox = Extract<
  ChatSandboxState,
  { readonly kind: "resting" }
> & { readonly configuration: StageConfiguration };

/**
 * A sandbox being started, on its way to rest, or awake and not connected yet:
 * nobody sends until that ends.
 */
export interface WaitingChatSandbox {
  readonly kind: "waiting";
  readonly sandbox: SandboxSummary;
  readonly configuration: StageConfiguration;
  /** `settled`: it is going to rest, and runs on when that fails. */
  readonly until: "awake" | "settled" | "connected";
}

/** The sandbox a chat's message box stands over: its sends go by it. */
export type ChatBoxSandbox = RestingChatSandbox | WaitingChatSandbox;

type UnreachableChatSandbox = Extract<
  ChatSandboxState,
  { readonly kind: "unreachable" }
>;

type MovingChatSandbox = Extract<ChatSandboxState, { readonly kind: "moving" }>;

export type ConnectingChatSandbox = Extract<
  ChatSandboxState,
  { readonly kind: "connecting" }
>;

/**
 * A sandbox chat's one line. `slot` takes the composer's place for every
 * role, and is the body before the transcript; `footer` sits under the chat
 * and leaves the composer to its mode. `text` is the line as one sentence,
 * for a surface that has room for nothing else (a sidebar row).
 */
export type ChatSandboxLine =
  | {
      readonly place: "slot";
      readonly text: string;
      readonly state: ChatSandboxState;
      readonly allowsPoolActions: boolean;
    }
  | {
      readonly place: "footer";
      readonly text: string;
      readonly state:
        | RestingChatSandbox
        | UnreachableChatSandbox
        | MovingChatSandbox
        | ConnectingChatSandbox;
      readonly allowsPoolActions: boolean;
    };

/**
 * What the composer does: its surface's own path, the slot line (nobody
 * sends), a wake of the resting sandbox on the next message, or the whole box
 * with Send off while the sandbox is on its way.
 */
export type ChatSandboxComposer =
  | { readonly kind: "ordinary" }
  | { readonly kind: "line" }
  | { readonly kind: "wake"; readonly sandbox: RestingChatSandbox }
  | { readonly kind: "waiting"; readonly sandbox: WaitingChatSandbox };

export interface ChatSandboxView {
  /** `null`: not a sandbox state to say; the surface keeps its own path. */
  readonly line: ChatSandboxLine | null;
  readonly composer: ChatSandboxComposer;
}

/**
 * A start this app asked of a resting sandbox and has no answer to yet:
 * `recent` until the list should have said so, then `overdue`.
 */
export type AskedSandboxStart = false | "recent" | "overdue";

/** What the viewer may do with the chat, beside what the sandbox is. */
export interface ChatSandboxViewer {
  /** Whether the host answers this device right now. */
  readonly reachable: boolean;
  readonly ownedByViewer: boolean;
  readonly environmentOwned: boolean;
  readonly startAsked: AskedSandboxStart;
}

const ORDINARY: ChatSandboxView = {
  line: null,
  composer: { kind: "ordinary" },
};

/**
 * The one resolver every chat surface consults for a sandbox chat: exactly
 * one line, or none, and one composer mode. The role changes only what the
 * composer may do, never which line shows.
 */
export function resolveChatSandbox(
  state: ChatSandboxState,
  viewer: ChatSandboxViewer,
): ChatSandboxView {
  switch (state.kind) {
    case "none":
      return ORDINARY;
    case "pending":
      // A host that answers is serving the chat; its own path speaks.
      return viewer.reachable
        ? ORDINARY
        : slotLine(state, unknownSandboxLine(state.name));
    case "moving":
      return movingView(state, viewer);
    case "connecting":
      return connectingView(state, viewer);
    case "failed":
      return slotLine(state, sandboxFailedChatLine(state.sandbox));
    case "released":
      return slotLine(
        state,
        sandboxReleasedChatLine(state.sandbox.displayName),
      );
    case "destroyed":
      return slotLine(
        state,
        taskSandboxEndLine(state.ended.name, state.ended.end),
      );
    case "resting":
      return restingView(state, viewer);
    case "unreachable":
      return {
        line: {
          place: "footer",
          text: unreachableSandboxLine(state.sandbox),
          state,
          allowsPoolActions: true,
        },
        composer: connectedComposer(state, viewer),
      };
  }
}

/** The whole box with Send off until Traycer is connected, for whoever may send there. */
function connectedComposer(
  { sandbox, configuration }: UnreachableChatSandbox,
  viewer: ChatSandboxViewer,
): ChatSandboxComposer {
  return configuration === null || !mayWake(viewer)
    ? { kind: "ordinary" }
    : {
        kind: "waiting",
        sandbox: {
          kind: "waiting",
          sandbox,
          configuration,
          until: "connected",
        },
      };
}

function slotLine(state: ChatSandboxState, text: string): ChatSandboxView {
  const listed = "sandbox" in state ? state.sandbox.state : undefined;
  const allowsPoolActions = sandboxStateAllowsPoolActions(
    state.kind === "moving" ? state.state : listed,
  );
  return {
    line: { place: "slot", text, state, allowsPoolActions },
    composer: { kind: "line" },
  };
}

/** The lifecycle gates new starts independently of the existing line. */
export function sandboxStateAllowsPoolActions(
  state: HostSandboxState | undefined,
): boolean {
  switch (state) {
    case "creating":
    case "resuming":
    case "starting":
    case "suspending":
    case "stopping":
    case "destroying":
      return false;
    default:
      return true;
  }
}

/**
 * Until the configuration it bills under resolves, a resting sandbox says its
 * state alone and nobody sends: no promise, no money, no wake with no payer.
 * One just asked to start reads as on its way, before the list says so. That
 * lapses: a request that got lost must not hide Resume for its whole budget.
 */
function restingView(
  state: Extract<ChatSandboxState, { readonly kind: "resting" }>,
  viewer: ChatSandboxViewer,
): ChatSandboxView {
  const { sandbox, configuration } = state;
  const stopped = sandbox.state === "stopped";
  if (viewer.startAsked === "recent" && !sandbox.frozen)
    return movingView(
      {
        kind: "moving",
        sandbox,
        state: stopped ? "starting" : "resuming",
        configuration,
      },
      viewer,
    );
  const text = `${sandbox.displayName} is ${stopped ? "stopped" : "suspended"}`;
  if (configuration === null) return slotLine(state, text);
  const known: RestingChatSandbox = { ...state, configuration };
  return {
    line: {
      place: "footer",
      text,
      state: known,
      allowsPoolActions: sandboxStateAllowsPoolActions(sandbox.state),
    },
    composer: restingComposer(known, viewer),
  };
}

function restingComposer(
  known: RestingChatSandbox,
  viewer: ChatSandboxViewer,
): ChatSandboxComposer {
  if (!mayWake(viewer)) return { kind: "ordinary" };
  const { sandbox, configuration } = known;
  return viewer.startAsked !== false && !sandbox.frozen
    ? {
        kind: "waiting",
        sandbox: { kind: "waiting", sandbox, configuration, until: "awake" },
      }
    : { kind: "wake", sandbox: known };
}

/** The box stays for whoever may wake the sandbox, under a payer known here. */
function movingView(
  state: MovingChatSandbox,
  viewer: ChatSandboxViewer,
): ChatSandboxView {
  const text = movingSandboxLine(state);
  const { sandbox, configuration } = state;
  const until = waitsUntil(state.state);
  if (until === null || configuration === null || !mayWake(viewer))
    return slotLine(state, text);
  return {
    line: { place: "footer", text, state, allowsPoolActions: false },
    composer: {
      kind: "waiting",
      sandbox: { kind: "waiting", sandbox, configuration, until },
    },
  };
}

function connectingView(
  state: ConnectingChatSandbox,
  viewer: ChatSandboxViewer,
): ChatSandboxView {
  const { sandbox, configuration } = state;
  if (configuration === null || !mayWake(viewer))
    return resolveChatSandbox(state.otherwise, viewer);
  return {
    line: {
      place: "footer",
      text: state.late
        ? unreachableSandboxLine(sandbox)
        : `Connecting to ${sandbox.displayName}…`,
      state,
      allowsPoolActions: false,
    },
    composer: {
      kind: "waiting",
      sandbox: { kind: "waiting", sandbox, configuration, until: "connected" },
    },
  };
}

function unreachableSandboxLine(sandbox: SandboxSummary): string {
  return `${sandbox.displayName} is running, but Traycer can’t connect`;
}

function waitsUntil(
  state: SandboxMovingState,
): WaitingChatSandbox["until"] | null {
  switch (state) {
    case "resuming":
    case "starting":
      return "awake";
    case "suspending":
    case "stopping":
      return "settled";
    case "creating":
    case "destroying":
    case "destroyed":
      return null;
  }
}

function mayWake(viewer: ChatSandboxViewer): boolean {
  return viewer.ownedByViewer || viewer.environmentOwned;
}

/** The sandbox the message box stands over, or `undefined`. */
export function boxSandboxOf(
  view: ChatSandboxView,
): ChatBoxSandbox | undefined {
  const { composer } = view;
  return composer.kind === "wake" || composer.kind === "waiting"
    ? composer.sandbox
    : undefined;
}

/** Whether the footer line stands for the message box as well, which then hides. */
export function footerReplacesBox(view: ChatSandboxView): boolean {
  const { line, composer } = view;
  return (
    line?.place === "footer" &&
    !line.allowsPoolActions &&
    composer.kind !== "waiting"
  );
}

/**
 * Whether a pick in the message box over this line can move the chat: its
 * sandbox rests, or runs where Traycer can't connect, so the chat's own
 * session is not there to allow it.
 */
export function sandboxLineTakesMove(line: ChatSandboxLine | null): boolean {
  if (line?.place !== "footer") return false;
  const { state } = line;
  return (
    state.kind === "resting" ||
    state.kind === "unreachable" ||
    (state.kind === "connecting" && state.late)
  );
}

/** The message held for a chat: none, one starting its sandbox, or one at rest. */
export type HeldChatMessage = "none" | "starting" | "waiting";

/** Why nobody sends from the box over this sandbox now, or `null`. */
export function sandboxSendRefusal(
  box: ChatBoxSandbox | undefined,
  held: HeldChatMessage,
): string | null {
  if (box === undefined) return null;
  if (box.kind === "waiting") return waitingSendRefusal(box);
  return held === "none"
    ? null
    : "Your last message is still waiting. See its line in the chat.";
}

function waitingSendRefusal(waiting: WaitingChatSandbox): string {
  const { sandbox, until } = waiting;
  if (until === "awake")
    return `You can send once ${sandbox.displayName} is awake.`;
  if (until === "connected")
    return `You can send once Traycer is connected to ${sandbox.displayName}.`;
  const word = sandbox.state === "stopping" ? "stopping" : "suspending";
  return `${sandbox.displayName} is ${word}. You can send again in a moment.`;
}

/** A copy's notice beside the line of a sandbox Traycer can't connect to. */
export const UNREACHABLE_SANDBOX_COPY_NOTICE =
  "This conversation stays readable while its sandbox reconnects.";

/** A sandbox whose state this device cannot tell yet. */
function unknownSandboxLine(name: string): string {
  return `${name} isn't available — this conversation stays readable.`;
}

/** A moving sandbox's line, as its row and setup line say it. */
function movingSandboxLine(state: MovingChatSandbox): string {
  if (sandboxCapacityWait(state.sandbox) !== null)
    return `${state.sandbox.displayName} · ${WAITING_FOR_CAPACITY}`;
  return `${hostSandboxStateWord(state.state)} ${state.sandbox.displayName} · pending`;
}
