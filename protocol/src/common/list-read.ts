import type { ListCheckFallback } from "./list-check-reader";

/** Diagnostic only. Neither a credential nor a cache key. */
export const LIST_READ_HEADER = "x-traycer-list-read";

const callers = [
  "chat-dock",
  "sandbox-page",
  "sandbox-query",
  "sandbox-row",
  "sandbox-wake",
  "capacity-wake",
  "sandbox-destroy",
  "batch-destroy",
  "stop-session",
  "chat-lifecycle",
  "account-refresh",
  "desktop-fleet",
  "desktop-verify",
  "desktop-browser",
  "desktop-window",
  "phone-fleet",
  "phone-directory",
  "host-ownership",
  "host-directory",
  "host-inventory",
  "registry-query",
  "registry-directory",
  "shared-client",
  "sandbox-tool",
  "host-wake",
  "dashboard-devices",
  "dashboard-sandboxes",
  "pool-environment",
  "pool-agent",
  "pool-drafts",
  "pool-task",
  "pool-deleted",
  "cli-config",
  "cli-image",
  "cli-placement",
  "cli-task",
  "chat-aged",
  "chat-snapshot",
  "chat-list",
  "chat-recheck",
  "chat-pickup",
  "chat-transfer",
  "chat-fork",
  "chat-recovery",
  "shell-owner",
  "drafts",
  "open-assistant",
  "deleted-chats",
  "chat-status",
  "records-task",
  "records-environment",
  "records-user",
  "host-relay",
  "pr-cold",
  "pr-incomplete",
  "pr-conditional",
] as const;
const reasons = [
  "mount",
  "timer",
  "focus",
  "mutation",
  "ring",
  "agent-tool",
  "cold-start",
  "eviction",
  "invalid-cursor",
  "mismatch",
  "retry",
  "user-action",
  "reconcile",
  "page",
] as const;

export type ListReason = (typeof reasons)[number];
export type ListRead = `${(typeof callers)[number]}:${ListReason}`;

/** Preserve caller attribution when a conditional read needs its ordinary operation. */
export function retryListRead(read: ListRead): ListRead {
  const separator = read.indexOf(":");
  return separator < 0
    ? read
    : (`${read.slice(0, separator)}:retry` as ListRead);
}

/** Reject the entire value at both IPC and HTTP boundaries, including duplicates. */
export function isListRead(value: unknown): value is ListRead {
  if (typeof value !== "string" || value.length > 48) return false;
  const [caller, reason, extra] = value.split(":");
  return (
    extra === undefined &&
    callers.some((c) => c === caller) &&
    reasons.some((r) => r === reason)
  );
}

/** A reader can join, reuse or discard an answer without making another request. */
export class ListReadActivity {
  private readonly counts = new Map<string, number>();
  private closed = false;
  private cancel: (() => void) | null = null;
  constructor(
    private readonly report: (counts: Record<string, number>) => void,
  ) {}

  count(
    read: ListRead,
    event:
      | "cache"
      | "join"
      | "discard"
      | "trigger"
      | "observers"
      | "history-overflow"
      | `fallback-${ListCheckFallback}`,
    amount: number,
  ): void {
    if (this.closed) return;
    if (!this.counts.size) {
      const timer = setTimeout(() => this.flush(), 60_000);
      this.cancel = () => clearTimeout(timer);
      if (
        typeof timer === "object" &&
        timer !== null &&
        "unref" in timer &&
        typeof timer.unref === "function"
      )
        timer.unref();
    }
    const key = `${read}:${event}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + amount);
  }

  close(): void {
    this.closed = true;
    this.flush();
  }

  private flush(): void {
    this.cancel?.();
    this.cancel = null;
    if (!this.counts.size) return;
    const totals = Object.fromEntries(this.counts);
    this.counts.clear();
    this.report(totals);
  }
}
