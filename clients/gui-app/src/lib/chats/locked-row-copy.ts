import { collaboratorComputer } from "@/lib/chats/collaborator-reference";

/**
 * What a teammate's chat says about where it lives: their computer, never
 * their host, which is never in this account's directory, so "offline" would
 * be read off a machine this device cannot observe, even while it runs.
 */
export function teammateChatLockTooltip(name: string | null): string {
  return lockTooltip(collaboratorComputer(name));
}

/** Whose computer a team's chat is on, where a member's name would stand. */
export const TEAM_COMPUTER_LABEL = "Team computer";

/** The same for a chat on a team's computer, which no one member owns. */
export function teamChatLockTooltip(): string {
  return lockTooltip("the team's computer");
}

function lockTooltip(computer: string): string {
  return `On ${computer}, not reachable from here. Opens read-only from the last published copy.`;
}
