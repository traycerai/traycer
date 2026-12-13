export interface Computer {
  hostId: string;
  name: string;
}
export interface Task {
  id: string;
  title: string;
}
export interface Chat {
  id: string;
  title: string;
}
export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
}
export interface Conversation {
  messages: readonly Message[];
  status: "connecting" | "ready" | "reconnecting" | "closed";
  working: boolean;
  readOnly: boolean;
  error: string | null;
}
export interface Thread {
  send(text: string): Promise<void>;
  close(): void;
}
export interface ComputerClient {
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
  computers(): Promise<readonly Computer[]>;
  connect(hostId: string): Promise<ComputerClient>;
  signOut(): Promise<void>;
}
export interface Client {
  restore(): Promise<Account | null>;
  signIn(
    showCode: (code: string, url: string) => void,
    signal: AbortSignal,
  ): Promise<Account>;
}
