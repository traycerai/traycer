import { useEffect, useState } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxEndOf,
  useSandboxEnd,
} from "@/hooks/sandboxes/use-sandbox-end-query";
import {
  sandboxListReadSentAt,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import type { SandboxEnd } from "@/lib/sandboxes/sandbox-status-row";
import { useEndedSandboxHost } from "@/stores/sandboxes/ended-sandbox-hosts-store";

/**
 * What the app can honestly say about a sandbox it knows by id.
 *
 * - `present`: the app's list holds it, and its last read answered.
 * - `stale`: the list holds it, but its last read failed, so the row is the
 *   one from before and its state may have moved.
 * - `ended`: something says it was destroyed. Either the app's own record of
 *   a member's destroy, or the server's answer for the row itself, with what
 *   ended it where that is known.
 * - `unknown`: anything less. A list that has not answered, and a list that
 *   answers without the sandbox: a destroyed sandbox leaves the list and so
 *   does one that was never the viewer's, so an absence there is not evidence
 *   of a destroy.
 */
export type SandboxPresence =
  | { readonly kind: "present"; readonly summary: SandboxSummary }
  | { readonly kind: "stale"; readonly summary: SandboxSummary }
  | { readonly kind: "ended"; readonly end: SandboxEnd | null }
  | { readonly kind: "unknown" };

/**
 * When this app first saw each sandbox id. A list read sent before then may
 * predate the sandbox itself, which is the one absence worth asking about
 * again. Kept for the app's life, so a card scrolled away and back, or the
 * card of a sandbox long gone, does not ask on every mount.
 */
const firstSeenAt = new Map<string, number>();

function firstSeenAtOf(sandboxId: string): number {
  const seen = firstSeenAt.get(sandboxId);
  if (seen !== undefined) return seen;
  const now = Date.now();
  firstSeenAt.set(sandboxId, now);
  return now;
}

export function useSandboxPresence(sandbox: {
  readonly sandboxId: string;
  readonly hostId: string;
}): SandboxPresence {
  const list = useSandboxList();
  const ended = useEndedSandboxHost(sandbox.hostId);
  const [seenAt] = useState(() => firstSeenAtOf(sandbox.sandboxId));
  const data = list.data ?? null;
  const summary =
    data === null
      ? null
      : (data.sandboxes.find((row) => row.id === sandbox.sandboxId) ?? null);
  const readSentAt = sandboxListReadSentAt(data);
  // The list answered before this sandbox was seen and does not hold it: it
  // may simply predate it, so ask once more rather than wait for the next tick.
  const predatesSandbox =
    data !== null &&
    summary === null &&
    (readSentAt === null || readSentAt < seenAt);
  const { refetch } = list;
  useEffect(() => {
    // A joined read can answer with an older send time and still owe a refresh.
    if (predatesSandbox) void refetch({ cancelRefetch: false });
  }, [predatesSandbox, readSentAt, refetch]);
  // The row itself is asked for only once the list has answered without it
  // and nothing here already says how it ended.
  const end = useSandboxEnd(
    sandbox.sandboxId,
    data !== null && summary === null && !predatesSandbox && ended === null,
  );
  if (summary !== null) {
    return list.isError
      ? { kind: "stale", summary }
      : { kind: "present", summary };
  }
  if (ended !== null) {
    return {
      kind: "ended",
      // The record is of a member's own destroy.
      end: { cause: "verb", actor: ended.actor, idleMinutes: null },
    };
  }
  const answered = sandboxEndOf(end.data);
  return answered === null
    ? { kind: "unknown" }
    : { kind: "ended", end: answered };
}
