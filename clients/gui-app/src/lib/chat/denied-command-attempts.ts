import { PERMISSION_WAITING_REASON_OPENING } from "@traycer/protocol/host/agent/gui/subscribe";
import type { MessageSegment } from "@/stores/composer/chat-store";

/**
 * Whether a prompt was answered as waiting on a permission request another
 * block's card carries: the host's waiting reason on a block with no request
 * of its own, which is the agent calling the same thing again. The attempt
 * neither ran nor was denied, so no row draws it; the open card shows it.
 */
export function isRepeatWaitingOnRequest(segment: MessageSegment): boolean {
  return (
    segment.kind === "approval" &&
    segment.request === undefined &&
    segment.decision !== null &&
    !segment.decision.approved &&
    (segment.decision.reason?.startsWith(PERMISSION_WAITING_REASON_OPENING) ??
      false)
  );
}

/** One transcript entry as {@link deniedCommandAttemptIds} reads it. */
export interface CommandAttemptEntry {
  readonly id: string;
  readonly kind: "failedCall" | "deniedApproval" | "other";
  readonly toolName: string | null;
  readonly inputSummary: string | null;
}

/**
 * The ids of the calls that never ran because a permission prompt for them was
 * denied, refused or turned into a request, open or settled. No call records that it
 * was denied: the call fails, and a denied approval names the same tool and
 * one-line input. Each denial takes the nearest such failed call before it
 * (the call streams before its prompt), else the nearest after it.
 *
 * ponytail: a heuristic over the summary; replace with the call's own denied
 * outcome once the host records one on the block.
 */
export function deniedCommandAttemptIds(
  entries: ReadonlyArray<CommandAttemptEntry>,
): ReadonlySet<string> {
  const keyOf = (entry: CommandAttemptEntry): string =>
    `${entry.toolName ?? ""}\n${entry.inputSummary ?? ""}`;
  const denied = new Set<string>();
  const matches = (entry: CommandAttemptEntry, key: string): boolean =>
    entry.kind === "failedCall" &&
    !denied.has(entry.id) &&
    keyOf(entry) === key;
  entries.forEach((entry, at) => {
    if (entry.kind !== "deniedApproval") return;
    const key = keyOf(entry);
    const before = entries
      .slice(0, at)
      .findLast((candidate) => matches(candidate, key));
    const call =
      before ??
      entries.slice(at + 1).find((candidate) => matches(candidate, key));
    if (call !== undefined) denied.add(call.id);
  });
  return denied;
}
