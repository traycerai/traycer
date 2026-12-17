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
 *   end.
 * - `pending` - a sandbox the task or the directory names, its state not
 *   known here.
 */
type ServerChatSandboxState =
  | { readonly kind: "none" }
  | { readonly kind: "pending"; readonly name: string }
  | {
      readonly kind: "moving";
      readonly sandbox: SandboxSummary;
      readonly state: SandboxMovingState;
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

type UnreachableChatSandbox = Extract<
  ChatSandboxState,
  { readonly kind: "unreachable" }
>;

export type ChatSandboxState = ServerChatSandboxState | OptimisticChatSandbox;

interface OptimisticChatSandbox {
  readonly kind: "optimistic";
  readonly moving: Extract<ServerChatSandboxState, { readonly kind: "moving" }>;
  readonly server: ServerChatSandboxState;
}

export function serverChatSandboxState(
  state: ChatSandboxState,
): ServerChatSandboxState {
  return state.kind === "optimistic" ? state.server : state;
}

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
        | OptimisticChatSandbox;
      readonly allowsPoolActions: boolean;
    };

/**
 * What the composer does: its surface's own path, the slot line (nobody
 * sends), or a wake of the resting sandbox on the next message.
 */
export type ChatSandboxComposer =
  | { readonly kind: "ordinary" }
  | { readonly kind: "line" }
  | { readonly kind: "wake"; readonly sandbox: RestingChatSandbox };

export interface ChatSandboxView {
  /** `null`: not a sandbox state to say; the surface keeps its own path. */
  readonly line: ChatSandboxLine | null;
  readonly composer: ChatSandboxComposer;
}

/** What the viewer may do with the chat, beside what the sandbox is. */
export interface ChatSandboxViewer {
  /** Whether the host answers this device right now. */
  readonly reachable: boolean;
  readonly ownedByViewer: boolean;
  readonly environmentOwned: boolean;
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
      return slotLine(state, movingSandboxLine(state));
    case "optimistic": {
      const server = resolveChatSandbox(state.server, viewer);
      return {
        composer: server.composer,
        line: {
          place: server.composer.kind === "line" ? "slot" : "footer",
          text: movingSandboxLine(state.moving),
          state,
          allowsPoolActions: server.line?.allowsPoolActions ?? true,
        },
      };
    }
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
          text: `${state.sandbox.displayName} is running, but Traycer can’t connect`,
          state,
          allowsPoolActions: true,
        },
        composer: { kind: "ordinary" },
      };
  }
}

function slotLine(state: ChatSandboxState, text: string): ChatSandboxView {
  const allowsPoolActions = sandboxStateAllowsPoolActions(
    "sandbox" in state ? state.sandbox.state : undefined,
  );
  return {
    line: { place: "slot", text, state, allowsPoolActions },
    composer: { kind: "line" },
  };
}

/** The listed lifecycle gates new starts independently of the existing line. */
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
 */
function restingView(
  state: Extract<ChatSandboxState, { readonly kind: "resting" }>,
  viewer: ChatSandboxViewer,
): ChatSandboxView {
  const text = `${state.sandbox.displayName} is ${state.sandbox.state === "stopped" ? "stopped" : "suspended"}`;
  const { configuration } = state;
  if (configuration === null) return slotLine(state, text);
  const known: RestingChatSandbox = { ...state, configuration };
  const wakes = viewer.ownedByViewer || viewer.environmentOwned;
  return {
    line: {
      place: "footer",
      text,
      state: known,
      allowsPoolActions: sandboxStateAllowsPoolActions(state.sandbox.state),
    },
    composer: wakes ? { kind: "wake", sandbox: known } : { kind: "ordinary" },
  };
}

/** The sandbox the next message wakes, or `undefined`. */
export function wakeOf(view: ChatSandboxView): RestingChatSandbox | undefined {
  return view.composer.kind === "wake" ? view.composer.sandbox : undefined;
}

/** A sandbox whose state this device cannot tell yet. */
function unknownSandboxLine(name: string): string {
  return `${name} isn't available — this conversation stays readable.`;
}

/** A moving sandbox's line, as its row and setup line say it. */
function movingSandboxLine(
  state: Extract<ChatSandboxState, { readonly kind: "moving" }>,
): string {
  if (sandboxCapacityWait(state.sandbox) !== null)
    return `${state.sandbox.displayName} · ${WAITING_FOR_CAPACITY}`;
  return `${hostSandboxStateWord(state.state)} ${state.sandbox.displayName} · pending`;
}
