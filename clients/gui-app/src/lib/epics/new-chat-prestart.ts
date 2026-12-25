import {
  createElement,
  useEffect,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { v4 as uuidv4 } from "uuid";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  chatDraftPrestartSubscribeServerFrameSchema,
  type ChatDraftPrestartReason,
  type ChatDraftPrestartState,
} from "@traycer/protocol/host/agent/gui/draft-prestart";
import type {
  WorktreeBindingWorkspaceMode,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type {
  StreamCloseReason,
  StreamMethodSupport,
} from "@traycer/protocol/host-transport/stream-session";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import {
  StreamRuntimeContext,
  useStreamMethodSupportFor,
  useStreamRuntimeBinding,
  type StreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";

const DRAFT_PRESTART_METHOD = "chat.draftPrestart.subscribe";

/** Where a new chat's Send creates it: a new task, or a chat inside `epicId`. */
type NewChatPrestartTarget =
  | { readonly kind: "new_task" }
  | { readonly kind: "task_chat"; readonly epicId: string };

export const NEW_TASK_PRESTART_TARGET: NewChatPrestartTarget = {
  kind: "new_task",
};

/** What a new chat's Send launches its agent with. */
export interface NewChatLaunch {
  readonly target: NewChatPrestartTarget;
  readonly settings: ChatRunSettings;
  readonly workspaceMode: WorktreeBindingWorkspaceMode;
  readonly worktreeIntent: WorktreeIntent | null;
  /** Primary first. */
  readonly workspaceFolders: ReadonlyArray<string>;
}

/** The ids a Send creates its chat with, and the early agent's stream close. */
export interface NewChatLaunchIds {
  readonly epicId: string;
  readonly chatId: string;
  /**
   * Called once the create naming these ids settles (success, refusal,
   * failure or a lost answer), or at once on any return that sends no create.
   */
  readonly close: () => void;
}

const NOTHING_TO_CLOSE = (): void => undefined;

function freshLaunchIds(target: NewChatPrestartTarget): NewChatLaunchIds {
  return {
    epicId: target.kind === "task_chat" ? target.epicId : uuidv4(),
    chatId: uuidv4(),
    close: NOTHING_TO_CLOSE,
  };
}

/**
 * The launch inputs two launches must share for one's early agent to serve
 * the other. Permission mode and ultracode are not among them: the host
 * applies both on every turn.
 */
function identityOf(
  draftKey: string,
  hostId: string,
  launch: NewChatLaunch,
): string {
  const { target, settings } = launch;
  return JSON.stringify([
    draftKey,
    hostId,
    target.kind === "task_chat" ? target.epicId : null,
    settings.harnessId,
    settings.model,
    settings.reasoningEffort,
    settings.serviceTier,
    settings.profileId,
    launch.workspaceMode,
    launch.worktreeIntent,
    launch.workspaceFolders,
  ]);
}

/**
 * The intent an early start launches with. A new task's draft that carries
 * none in a folder has its chat bound, at the chat's first open, to one Local
 * row per folder with the first as primary; the start names those rows, so
 * the agent it starts is the one that chat's first turn adopts. The create
 * itself still carries none.
 */
function startIntentOf(launch: NewChatLaunch): WorktreeIntent | null {
  if (
    launch.worktreeIntent !== null ||
    launch.target.kind !== "new_task" ||
    launch.workspaceMode === "folderless" ||
    launch.workspaceFolders.length === 0
  ) {
    return launch.worktreeIntent;
  }
  return {
    entries: launch.workspaceFolders.map((workspacePath, index) => ({
      kind: "local",
      workspacePath,
      repoIdentifier: null,
      isPrimary: index === 0,
    })),
  };
}

interface PrestartStream {
  readonly identity: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly close: () => void;
}

/**
 * Whether a close came from the stream's own client rather than the host:
 * the client closed with the session open (which the session hears as
 * `caller`), or the session was opened on a client already closed
 * (`CLIENT_CLOSED`). Neither is the host's verdict on the draft.
 */
function closedUnderneath(reason: StreamCloseReason | null): boolean {
  return (
    reason === null ||
    reason.kind === "caller" ||
    reason.details.code === "CLIENT_CLOSED"
  );
}

/**
 * `awaiting_edit`: nothing opens until the person edits the draft. `armed`:
 * a stream opens whenever the inputs allow one. `stopped`: the host refused
 * or ended the stream for `identity`; nothing opens until the inputs differ
 * from it or the draft is cleared.
 */
type SlotGate =
  | { readonly kind: "awaiting_edit" }
  | { readonly kind: "armed" }
  | { readonly kind: "stopped"; readonly identity: string };

const AWAITING_EDIT: SlotGate = { kind: "awaiting_edit" };
const ARMED: SlotGate = { kind: "armed" };

export interface NewChatPrestartDraft {
  /** The draft whose Send takes the stream's ids (`takeNewChatPrestart`). */
  readonly draftKey: string | null;
  /** The host the Send creates the chat on. */
  readonly hostId: string | null;
  /** Whether the draft may hold an agent at all: false closes the stream. */
  readonly eligible: boolean;
  /**
   * What Send would launch with, or null while there is nothing to start:
   * Send would not be allowed, or what it would launch is not known yet.
   */
  readonly launch: NewChatLaunch | null;
  /**
   * The chat id the draft already shows, for its first stream. An id names
   * one launch only, so a stream after that one takes a new id.
   */
  readonly chatId?: string;
}

/** A stream client for `hostId`, and what it knows of the host's method. */
interface SlotClient {
  readonly hostId: string;
  readonly binding: StreamRuntimeBinding;
  readonly support: StreamMethodSupport | null;
}

interface SlotInputs extends NewChatPrestartDraft {
  readonly client: SlotClient | null;
}

/** Streams whose ids a Send took; each closes when its create settles. */
const handedStreams = new Set<PrestartStream>();
/** The ids of drafts whose first stream may have started an agent, for a chat not made yet. */
const openedChatIds = new Set<string>();
/** Each mounted composer's slot, by its draft key. */
const slotsByDraftKey = new Map<string, NewChatPrestartSlot>();

/**
 * One composer's early-agent stream. At most one is open, for one identity
 * (draft key, host, launch inputs); it is replaced only when that identity
 * changes, never because a client object, a method-support reading or a
 * render changed.
 */
class NewChatPrestartSlot {
  private gate: SlotGate = AWAITING_EDIT;
  private stream: PrestartStream | null = null;
  private inputs: SlotInputs = {
    draftKey: null,
    hostId: null,
    eligible: false,
    launch: null,
    client: null,
  };
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly edited = (): boolean => this.gate.kind !== "awaiting_edit";

  /**
   * An editor update the person made. It only arms: the draft inputs it
   * would be weighed against are the last render's, from before the edit,
   * so the render it causes opens the stream.
   */
  readonly noteEdit = (): void => {
    if (this.gate.kind === "awaiting_edit") this.setGate(ARMED);
  };

  update(inputs: SlotInputs): void {
    this.inputs = inputs;
    this.reconcile();
  }

  /** Closes the stream; the next edit may open another. */
  release(): void {
    this.closeStream();
    this.setGate(AWAITING_EDIT);
  }

  /**
   * Whether a Send of `launch` creates the chat under the id the draft already
   * shows. Changes nothing, unlike `take`.
   */
  keepsChatId(
    draftKey: string,
    hostId: string,
    launch: NewChatLaunch,
  ): boolean {
    const { chatId } = this.inputs;
    if (chatId === undefined) return false;
    return this.stream === null
      ? !openedChatIds.has(chatId)
      : this.stream.chatId === chatId &&
          this.stream.identity === identityOf(draftKey, hostId, launch);
  }

  /**
   * The stream's ids, single-use: the stream leaves this slot whatever the
   * answer, and the next stream needs a new edit. Given whenever the stream
   * was opened for `launch`, answered by the host or not: the host holds its
   * agent for a create naming those ids if the stream's open reached it
   * first, and its id check refuses the open otherwise, so the chat gets one
   * agent either way. A stream opened for other inputs closes, and the Send
   * gets fresh ids. `null` when no agent was ever started for the draft, so
   * an id it already shows is still its own to use.
   */
  take(
    draftKey: string,
    hostId: string,
    launch: NewChatLaunch,
  ): NewChatLaunchIds | null {
    const stream = this.stream;
    this.stream = null;
    this.setGate(AWAITING_EDIT);
    if (stream === null) {
      const { chatId } = this.inputs;
      return chatId !== undefined && openedChatIds.has(chatId)
        ? freshLaunchIds(launch.target)
        : null;
    }
    if (stream.identity !== identityOf(draftKey, hostId, launch)) {
      stream.close();
      return freshLaunchIds(launch.target);
    }
    handedStreams.add(stream);
    return {
      epicId: stream.epicId,
      chatId: stream.chatId,
      close: () => {
        handedStreams.delete(stream);
        stream.close();
      },
    };
  }

  private reconcile(): void {
    const { draftKey, hostId, eligible, launch, client } = this.inputs;
    if (!eligible || draftKey === null) {
      this.release();
      return;
    }
    // Nothing to start (Send would not be allowed, what it would launch is
    // not known yet, or it has nowhere to go): what the stream was opened for
    // still stands, so it is neither closed nor replaced.
    if (launch === null || hostId === null) return;
    const identity = identityOf(draftKey, hostId, launch);
    if (this.stream !== null) {
      if (this.stream.identity === identity) return;
      this.closeStream();
    }
    if (this.gate.kind === "stopped" && this.gate.identity !== identity) {
      this.setGate(ARMED);
    }
    if (this.gate.kind !== "armed") return;
    if (
      client === null ||
      client.hostId !== hostId ||
      client.support === "unsupported"
    ) {
      return;
    }
    this.stream = this.open(client.binding, identity, launch);
  }

  private unusedChatId(): string {
    const { chatId } = this.inputs;
    if (chatId === undefined || openedChatIds.has(chatId)) return uuidv4();
    openedChatIds.add(chatId);
    return chatId;
  }

  private open(
    binding: StreamRuntimeBinding,
    identity: string,
    launch: NewChatLaunch,
  ): PrestartStream {
    const epicId =
      launch.target.kind === "task_chat" ? launch.target.epicId : uuidv4();
    const chatId = this.unusedChatId();
    // The stream may outlive the composer that opened it (a Send hands it to
    // the create), so it holds its own reference on the transport.
    const releaseTransport = binding.retain?.() ?? null;
    const session = binding.wsStreamClient.subscribe(DRAFT_PRESTART_METHOD, {
      epicId,
      chatId,
      target:
        launch.target.kind === "new_task"
          ? { kind: "new_task" }
          : { kind: "task_chat" },
      settings: launch.settings,
      workspaceMode: launch.workspaceMode,
      worktreeIntent: startIntentOf(launch),
    });
    let closed = false;
    const stream: PrestartStream = {
      identity,
      epicId,
      chatId,
      close: () => {
        if (closed) return;
        closed = true;
        session.close();
        releaseTransport?.();
      },
    };
    session.onServerFrame((envelope) => {
      const frame =
        chatDraftPrestartSubscribeServerFrameSchema.safeParse(envelope);
      if (!frame.success) return;
      this.onState(stream, frame.data.state, frame.data.reason);
    });
    session.onStatusChange((status, reason) => {
      if (status !== "closed" || closed) return;
      if (closedUnderneath(reason)) this.dropped(stream);
      else this.ended(stream, false);
    });
    return stream;
  }

  private onState(
    stream: PrestartStream,
    state: ChatDraftPrestartState,
    reason: ChatDraftPrestartReason | null,
  ): void {
    switch (state) {
      case "starting":
      case "ready":
        return;
      case "ended":
        this.ended(stream, reason === "idle");
        return;
      case "already_sent":
      case "unsupported":
        // No agent runs under the id: its chat exists, as the draft's own
        // message left without the draft saying so, or nothing was started.
        // The next Send names it, which makes no second chat.
        openedChatIds.delete(stream.chatId);
        this.ended(stream, false);
        return;
      case "failed":
        this.ended(stream, false);
        return;
    }
  }

  /**
   * The host is done with `stream`. Only its ordinary idle end lets the next
   * edit start another; any other end holds until the inputs change or the
   * draft is cleared, so an agent that cannot start costs one attempt.
   */
  private ended(stream: PrestartStream, reopensOnEdit: boolean): void {
    if (this.stream !== stream) return;
    this.closeStream();
    this.setGate(
      reopensOnEdit
        ? AWAITING_EDIT
        : { kind: "stopped", identity: stream.identity },
    );
  }

  /**
   * The transport closed `stream`, not the host: the identity still stands,
   * so the next live client opens it again.
   */
  private dropped(stream: PrestartStream): void {
    if (this.stream !== stream) return;
    this.closeStream();
  }

  private closeStream(): void {
    const stream = this.stream;
    this.stream = null;
    stream?.close();
  }

  private setGate(gate: SlotGate): void {
    const wasEdited = this.edited();
    this.gate = gate;
    if (wasEdited === this.edited()) return;
    for (const listener of this.listeners) listener();
  }
}

export interface NewChatPrestartSlotState {
  readonly slot: NewChatPrestartSlot;
  /**
   * Whether the person has edited the draft since it was last cleared, sent
   * or idle: only then is there a launch to compute.
   */
  readonly edited: boolean;
}

/** A composer's early-agent slot, which lives as long as the composer. */
export function useNewChatPrestartOwner(): NewChatPrestartSlot {
  const [slot] = useState(() => new NewChatPrestartSlot());
  return slot;
}

export function useNewChatPrestartSlot(): NewChatPrestartSlotState {
  return useNewChatPrestartState(useNewChatPrestartOwner());
}

export function useNewChatPrestartState(
  slot: NewChatPrestartSlot,
): NewChatPrestartSlotState {
  const edited = useSyncExternalStore(slot.subscribe, slot.edited, slot.edited);
  return { slot, edited };
}

/**
 * Keeps one agent started on `hostId` for the new chat a draft would create,
 * from the person's first edit (`slot.noteEdit`) while the draft is
 * `eligible`. A launch change replaces the stream with new ids; `launch`
 * null (nothing to start yet) leaves it as it is; `eligible` false or
 * an unmount closes it. Returns the element that holds the host's stream
 * client, to be rendered beside the composer.
 */
export function useNewChatPrestart(
  state: NewChatPrestartSlotState,
  draft: NewChatPrestartDraft,
): ReactNode {
  const { slot, edited } = state;
  const { draftKey, hostId, eligible, launch, chatId } = draft;
  const [client, setClient] = useState<SlotClient | null>(null);
  const connectTo = edited && eligible ? hostId : null;
  useEffect(() => {
    if (draftKey === null) return;
    slotsByDraftKey.set(draftKey, slot);
    return () => {
      if (slotsByDraftKey.get(draftKey) === slot) {
        slotsByDraftKey.delete(draftKey);
      }
    };
  }, [draftKey, slot]);
  useEffect(() => {
    slot.update({ draftKey, hostId, eligible, launch, chatId, client });
  }, [chatId, client, draftKey, eligible, hostId, launch, slot]);
  useEffect(() => () => slot.release(), [slot]);
  // Keyed by host: a client is only ever reported for the host it was built
  // for, never a previous host's while the next one's is acquired.
  return connectTo === null
    ? null
    : createElement(NewChatPrestartConnection, {
        key: connectTo,
        hostId: connectTo,
        onClient: setClient,
      });
}

/**
 * The stream transport the app already holds for `hostId` while the window
 * follows that host, or that host's own shared one: an early start never
 * dials a socket of its own beside the app's to the same machine. Provided
 * to the reader below as a surface provides its pin's transport, so a client
 * that has closed reads as none, and its close re-renders the reader.
 */
function NewChatPrestartConnection(props: {
  readonly hostId: string;
  readonly onClient: Dispatch<SetStateAction<SlotClient | null>>;
}): ReactNode {
  const surface = useSurfaceHostStreamBinding(props.hostId);
  return createElement(
    StreamRuntimeContext.Provider,
    { value: surface?.hostId === props.hostId ? surface : null },
    createElement(NewChatPrestartClient, props),
  );
}

function NewChatPrestartClient(props: {
  readonly hostId: string;
  readonly onClient: Dispatch<SetStateAction<SlotClient | null>>;
}): null {
  const { hostId, onClient } = props;
  const binding = useStreamRuntimeBinding();
  const support = useStreamMethodSupportFor(
    binding?.wsStreamClient ?? null,
    DRAFT_PRESTART_METHOD,
  );
  useEffect(() => {
    onClient((previous) => {
      if (binding === null) return null;
      const unchanged =
        previous?.hostId === hostId &&
        previous.binding === binding &&
        previous.support === support;
      return unchanged ? previous : { hostId, binding, support };
    });
  }, [binding, hostId, onClient, support]);
  useEffect(() => () => onClient(null), [onClient]);
  return null;
}

/**
 * The ids a Send of the draft creates its chat with, launching `launch` on
 * `hostId`: those of the agent the draft's composer started for exactly that
 * launch, or fresh ones (see `NewChatPrestartSlot.take`).
 */
export function takeNewChatLaunchIds(
  draftKey: string,
  hostId: string,
  launch: NewChatLaunch,
): NewChatLaunchIds {
  return (
    takeNewChatPrestart(draftKey, hostId, launch) ??
    freshLaunchIds(launch.target)
  );
}

/** As {@link takeNewChatLaunchIds}, or `null` when no agent was started for the draft. */
export function takeNewChatPrestart(
  draftKey: string,
  hostId: string,
  launch: NewChatLaunch,
): NewChatLaunchIds | null {
  return slotsByDraftKey.get(draftKey)?.take(draftKey, hostId, launch) ?? null;
}

/** Whether `takeNewChatPrestart` would leave the draft the id it shows. */
export function newChatPrestartKeepsChatId(
  draftKey: string,
  hostId: string,
  launch: NewChatLaunch,
): boolean {
  return (
    slotsByDraftKey.get(draftKey)?.keepsChatId(draftKey, hostId, launch) ?? true
  );
}

/**
 * Closes every early-agent stream, each composer's and each a Send took:
 * they were opened for the outgoing account.
 */
export function closeAllNewChatPrestarts(): void {
  for (const slot of slotsByDraftKey.values()) slot.release();
  for (const stream of handedStreams) stream.close();
  handedStreams.clear();
}
