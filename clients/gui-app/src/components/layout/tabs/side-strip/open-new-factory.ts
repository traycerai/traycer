import { startNewFactory } from "@/components/task-bots/new-conversation-actions";

/** Starts a new factory: a draft whose bot asks what the factory should keep doing. */
export function openNewFactory(): void {
  startNewFactory();
}
