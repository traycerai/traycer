import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import { createChatDurableCache } from "@/stores/chats/chat-durable-cache";

interface ChatIdentity {
  readonly epicId: string;
  readonly chatId: string;
}

interface AskedSleep {
  readonly sandboxId: string;
  readonly since: number;
}

/** For each chat, the last sleep of its sandbox that this app asked to end. */
const askedSleeps = createChatDurableCache<AskedSleep>(200);

clearOnAccountChange(askedSleeps.clear);

/**
 * A sleep by the time the sandbox came to rest, which a wake that failed
 * keeps: the rest it falls back into is the same sleep.
 */
function sleepOf(sandbox: SandboxSummary): AskedSleep {
  return {
    sandboxId: sandbox.id,
    since: sandbox.restingSince ?? sandbox.lastTransitionAt,
  };
}

export function noteAskedSleep(
  chat: ChatIdentity,
  sandbox: SandboxSummary,
): void {
  askedSleeps.set(chat, sleepOf(sandbox));
}

export function sleepWasAsked(
  chat: ChatIdentity,
  sandbox: SandboxSummary,
): boolean {
  const asked = askedSleeps.get(chat);
  const sleep = sleepOf(sandbox);
  return asked?.sandboxId === sleep.sandboxId && asked.since === sleep.since;
}
