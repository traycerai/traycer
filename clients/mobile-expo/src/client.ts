import type { TaskListGroupInput } from "../../gui-app/src/components/layout/tabs/side-strip/task-list-grouping";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { AccountReads } from "./ui/settings/accountReads";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { RemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-rpc-types";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatComposerSubmitSource } from "@/lib/chats/resolve-steer-submit";
import type {
  ChatSessionStoreHandle,
  SentChatMessageAction,
} from "@/stores/chats/chat-session-store";
import type { RenderedMessagesInput } from "@/stores/chats/rendered-messages";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { Readable } from "./live/directory/plane";
type Remote = RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>;

/** One transcript row and its parts, as the reference app models them. */
export type { ChatMessage, MessageSegment, TranscriptListRow };

/**
 * The reference app's chat session. Read it with a selector,
 * `thread.session.store((state) => state.queue)`, and act through
 * `thread.session.store.getState()`: `sendMessage`, `stopTurn`, `queueCancel`,
 * `requestAnswer` and the rest. An action returns its client action id, or
 * null when it was not sent.
 */
export type ChatSession = ChatSessionStoreHandle;

/** What `useRenderedMessages` reads, without the identity of the view. */
export type TranscriptRecords = Omit<
  RenderedMessagesInput,
  "epicId" | "ownerId" | "ownerKind" | "viewTabId"
> & {
  readonly window: TranscriptWindow | null;
  readonly earlier: "available" | "loading" | "failed" | null;
  readonly judgingApprovalIds: ReadonlySet<string>;
  readonly backgroundToolBlockIds: ReadonlySet<string>;
};

export interface TranscriptSource {
  getSnapshot(): TranscriptRecords;
  subscribe(listener: () => void): () => void;
}

/** A refused action, with the host's own reason. */
export interface ActionRefusal {
  readonly clientActionId: string;
  readonly code: string | null;
  readonly reason: string;
}

/** A message as the field that wrote it hands it over. */
export interface TypedMessage {
  /** What the agent gets. */
  readonly content: JsonContent;
  /** What the field takes back when the send is refused. */
  readonly typed: JsonContent;
  readonly settings: ChatRunSettings;
  /** What sent it. Command-Return can steer where Send waits its turn. */
  readonly source: ChatComposerSubmitSource;
  /** Written in the Detailed view, where a follow-up waits instead of joining. */
  readonly detailed: boolean;
}
export interface Computer {
  hostId: string;
  name: string;
  /** Whether it can be connected to now. The list includes computers that cannot. */
  connectable: boolean;
}

export type ConnectionRefusal = {
  readonly kind: "app-too-old" | "host-too-old" | "refused";
  /** The computer's own words, when it gave any. */
  readonly reason: string | null;
};

export interface ConnectionState {
  /**
   * `connecting` is the first dial. `reconnecting` recovers by itself on the
   * same `ComputerClient`. `lost` does not: dispose it and connect again.
   */
  readonly state: "connecting" | "connected" | "reconnecting" | "lost";
  /** When this state began. */
  readonly since: number;
  /** Set only with `lost`. */
  readonly refusal: ConnectionRefusal | null;
}

export interface Connection extends Readable<ConnectionState> {
  /** Dials now instead of waiting out the current delay. */
  retry(): void;
}

/** What a request to this account's servers needs, for one sign-in. */
export interface AccountLink {
  readonly userId: string;
  readonly authnBaseUrl: string;
  readonly relayBaseUrl: string;
  /** Aborts when the sign-in ends, never on a reconnect. */
  readonly signal: AbortSignal;
  /** The newest token, or null once the sign-in has ended. */
  getBearerToken(): string | null;
}
export interface Task {
  placement?: TaskListGroupInput;
  kind?: "task" | "factory";
  createdAt?: number;
  recentAt?: number;
  updatedAt?: number;
  pinned?: boolean;
  id: string;
  title: string;
}
export interface Chat {
  /** Set only for a replica. Verify its owner before opening or editing. */
  remoteHostId?: string;
  appearance?: ChatAppearance;
  kind?: "bot" | "worker" | "thread";
  parentId?: string | null;
  threadOf?: string | null;
  archived?: boolean;
  createdAt?: number;
  updatedAt?: number;
  id: string;
  title: string;
}
export interface ChatAttachment {
  name: string;
  image: boolean;
  hash?: string;
  uri?: string;
}
export interface Thread {
  readonly session: ChatSession;
  readonly records: TranscriptSource;
  /** Reads back until this row or message is loaded. False when it is gone. */
  loadThrough(rowOrMessageId: string): Promise<boolean>;
  /**
   * The rendered row a search hit, notification or link points at, read into
   * the window first when it is not there yet. Null when the chat has none.
   */
  locate(target: ChatTranscriptJumpTarget): Promise<string | null>;
  /** Null once the host accepts the action, or its refusal. */
  settled(clientActionId: string): Promise<ActionRefusal | null>;
  /**
   * Puts a typed message on its way, joining the running turn or waiting for
   * the next by the reference's rule. Null when it could not be sent at all. A
   * refusal hands `typed` back through the session's `failedSendRestoration`.
   */
  submit(message: TypedMessage): SentChatMessageAction | null;
  /**
   * `submit` with the chat's own settings, answered when the host has. A
   * reaction, as `personReactionContent` writes it, joins the running turn.
   */
  sendContent(content: JsonContent): Promise<ActionRefusal | null>;
  /** Whether its screen is in front. One that is covered updates slowly. */
  setShown(shown: boolean): void;
  /** Shortens the wait after a drop. The stream recovers by itself too. */
  refresh(): void;
  /** Reads the page of rows above the oldest one shown. */
  loadEarlier(): void;
  send(text: string): Promise<void>;
  close(): void;
}
export interface BorrowedComputer {
  readonly computer: ComputerClient;
  release(): void;
}

export interface ComputerClient {
  /** Also reaches team computers and awake sandboxes. */
  peer?: (hostId: string) => Promise<ComputerClient>;
  /** As `peer`, for a while: the last release ends what `peer` did not open. */
  borrow?: (hostId: string) => Promise<BorrowedComputer>;
  /**
   * Set on a client made by `peer` or `copies`: the computer the app works
   * through, which the lists of the task and the account are read from.
   */
  readonly home?: ComputerClient;
  /** Null for the sample. */
  readonly account: AccountLink | null;
  /** Traycer cloud, opened on the first call. Null for the sample. */
  pool(): ComputerClient["remote"];
  readonly accountReads?: AccountReads;
  readonly name: string;
  /**
   * The sample's simulated connection, for a screen whose requests it answers.
   * Never set together with `remote`; `connectionOf` reads whichever there is.
   */
  readonly simulated?: ComputerClient["remote"];
  readonly remote: {
    readonly session: Pick<Remote["session"], "sendUnary">;
    readonly streamClient: IHostStreamClient<HostStreamRpcRegistry>;
    readonly connection: Connection;
    readonly hostId: string;
    readonly userId: string;
    readonly signal: AbortSignal;
    /** The version this computer negotiated, or null before it has. */
    unaryVersion(method: keyof HostRpcRegistry & string): SchemaVersion | null;
  } | null;
  editSample?: (taskId: string, chat: Chat) => void;
  addSample?: (task: Task, chat: Chat | null, initial: string) => void;
  tasks(): Promise<readonly Task[]>;
  chats(taskId: string): Promise<readonly Chat[]>;
  /**
   * The chats of another computer as Traycer cloud keeps them, read-only, for
   * while that computer is away. Null where there is no cloud to read from.
   */
  copies(hostId: string): ComputerClient | null;
  open(taskId: string, chatId: string): Thread;
  dispose(): void;
}
export interface Account {
  readonly userId: string | null;
  computers(): Promise<readonly Computer[]>;
  connect(hostId: string): Promise<ComputerClient>;
  /** Traycer cloud in place of a computer, for when none can be reached. */
  cloud(): ComputerClient | null;
  signOut(): Promise<void>;
}
export interface Client {
  /** Opens without asking to sign in. Only the performance workspace does. */
  readonly opensAtStart: boolean;
  signInWithLinkCode?: (
    code: string,
    signal: AbortSignal,
    showMatchCode: (matchCode: string | null) => void,
  ) => Promise<Account>;
  restore(): Promise<Account | null>;
  signIn(
    showCode: (
      code: string,
      url: string,
      details: { expiresAtMs: number; verificationUri: string },
    ) => void,
    signal: AbortSignal,
  ): Promise<Account>;
}
