import type { PersonReactionEmoji } from "@traycer/protocol/host/courier/person-reaction";
import type { TaskListGroupInput } from "../../gui-app/src/components/layout/tabs/side-strip/task-list-grouping";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { AccountReads } from "./ui/settings/accountReads";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { RemoteHostTransport } from "@traycer-clients/shared/host-transport/remote/create-remote-transport";
import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
type Remote = RemoteHostTransport<HostRpcRegistry, HostStreamRpcRegistry>;
export interface Computer {
  hostId: string;
  name: string;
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
export interface Message {
  attachments?: readonly ChatAttachment[];
  timestamp?: number;
  id: string;
  role: "user" | "assistant" | "participant" | "activity";
  author?: string;
  delivery?: "Queued" | "Steering" | "Paused";
  quoted?: { author: string; quote: string };
  reaction?: PersonReactionEmoji;
  recordId?: string;
  replyBlockId?: string;
  card?: "info" | "file" | "check-circle" | "alert-circle" | "help-circle";
  artifactId?: string;
  text: string;
}
export interface Conversation {
  reactions?: boolean;
  windowId?: number;
  syncing?: boolean;
  earlier?: "available" | "loading" | "failed" | null;
  settings?: ChatRunSettings | null;
  approvals?: readonly {
    id: string;
    title: string;
    detail: string;
    options: readonly { id: string; label: string }[];
  }[];
  messages: readonly Message[];
  status: "connecting" | "ready" | "reconnecting" | "closed";
  working: boolean;
  readOnly: boolean;
  error: string | null;
}
export interface Thread {
  react?: (
    messageId: string,
    emoji: PersonReactionEmoji | null,
  ) => Promise<void>;
  refresh?: () => void;
  loadEarlier?: () => void;
  selectSettings?: (settings: ChatRunSettings) => void;
  answerApproval?: (id: string, optionId: string) => void;
  stop?: () => void;
  send(text: string): Promise<void>;
  close(): void;
}
export interface ComputerClient {
  peer?: (hostId: string) => Promise<ComputerClient>;
  readonly accountReads?: AccountReads;
  readonly name: string;
  readonly remote: {
    readonly session: Pick<Remote["session"], "sendUnary">;
    readonly streamClient: IStreamClient<HostStreamRpcRegistry>;
    readonly hostId: string;
    readonly userId: string;
    readonly signal: AbortSignal;
  } | null;
  editSample?: (taskId: string, chat: Chat) => void;
  addSample?: (task: Task, chat: Chat | null, initial: string) => void;
  tasks(): Promise<readonly Task[]>;
  chats(taskId: string): Promise<readonly Chat[]>;
  open(
    taskId: string,
    chatId: string,
    onChange: (state: Conversation) => void,
  ): Thread;
  dispose(): void;
}
export interface Account {
  readonly userId: string | null;
  computers(): Promise<readonly Computer[]>;
  connect(hostId: string): Promise<ComputerClient>;
  signOut(): Promise<void>;
}
export interface Client {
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
