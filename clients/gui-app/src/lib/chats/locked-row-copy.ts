import { collaboratorComputer } from "@/lib/chats/collaborator-reference";

/**
 * What a teammate's chat says about where it lives: their computer, never
 * their host, which is never in this account's directory, so "offline" would
 * be read off a machine this device cannot observe, even while it runs.
 */
export function teammateChatLockTooltip(name: string | null): string {
  return `On ${collaboratorComputer(name)}, not reachable from here. Opens read-only from the last published copy.`;
}
