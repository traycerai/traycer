import { useEffect, useState } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxListReadSentAt,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";

/**
 * Whether a sandbox still exists, as far as the app's list can honestly say.
 *
 * - `present`: the list holds it, and its last read answered.
 * - `stale`: the list holds it, but its last read failed, so the row is the
 *   one from before and its state may have moved.
 * - `absent`: a read sent after this app first saw the sandbox answered
 *   without it. Destroyed sandboxes are not listed, so it is gone.
 * - `unknown`: anything less. No answer yet, or an answer that predates the
 *   sandbox and so could not have listed it. An unanswered list claims
 *   nothing.
 */
export type SandboxPresence =
  | { readonly kind: "present"; readonly summary: SandboxSummary }
  | { readonly kind: "stale"; readonly summary: SandboxSummary }
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" };

/**
 * When this app first saw each sandbox id, which is what dates an absence: a
 * list read sent before then may predate the sandbox itself. Kept for the
 * app's life, so a card scrolled away and back does not ask again.
 */
const firstSeenAt = new Map<string, number>();

function firstSeenAtOf(sandboxId: string): number {
  const seen = firstSeenAt.get(sandboxId);
  if (seen !== undefined) return seen;
  const now = Date.now();
  firstSeenAt.set(sandboxId, now);
  return now;
}

export function useSandboxPresence(sandboxId: string): SandboxPresence {
  const list = useSandboxList();
  const [seenAt] = useState(() => firstSeenAtOf(sandboxId));
  const data = list.data ?? null;
  const summary =
    data === null
      ? null
      : (data.sandboxes.find((row) => row.id === sandboxId) ?? null);
  const readSentAt = sandboxListReadSentAt(data);
  const answeredSinceSeen = readSentAt !== null && readSentAt >= seenAt;
  // The list answered before this sandbox was seen and does not hold it: it
  // may simply predate it, so ask once more rather than wait for the next tick.
  const predatesSandbox =
    data !== null && summary === null && !answeredSinceSeen;
  const { refetch } = list;
  useEffect(() => {
    if (predatesSandbox) void refetch({ cancelRefetch: false });
  }, [predatesSandbox, refetch]);
  if (summary !== null) {
    return list.isError
      ? { kind: "stale", summary }
      : { kind: "present", summary };
  }
  return answeredSinceSeen ? { kind: "absent" } : { kind: "unknown" };
}
