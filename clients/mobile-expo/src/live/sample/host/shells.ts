import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";

/** The shells that the sample's chats started, as the chats show them. */
export interface SampleShells {
  /** Empty for a chat without any. */
  of(epicId: string, chatId: string): readonly ManagedCommand[];
  /** Runs after one starts, stops, changes or is deleted. */
  subscribe(listener: (epicId: string, chatId: string) => void): () => void;
}
