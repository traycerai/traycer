import { withListTrigger } from "@/lib/list-reads";
import { useQueryClient } from "@tanstack/react-query";
import { useEffectEvent, useEffect, useMemo } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useSandboxEnds } from "@/hooks/sandboxes/use-sandbox-end-query";
import {
  sandboxListReadSentAt,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import type { SandboxEnd } from "@/lib/sandboxes/sandbox-status-row";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";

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

/** One answer per sandbox, in order. */
export function useSandboxPresences(
  sandboxes: ReadonlyArray<{
    readonly sandboxId: string;
    readonly hostId: string;
  }>,
): ReadonlyArray<SandboxPresence> {
  const list = useSandboxList();
  const endedByHostId = useEndedSandboxHostsStore((state) => state.byHostId);
  const seenAt = useMemo(
    () => sandboxes.map((sandbox) => firstSeenAtOf(sandbox.sandboxId)),
    [sandboxes],
  );
  const data = list.data ?? null;
  const readSentAt = sandboxListReadSentAt(data);
  const known = sandboxes.map((sandbox, index) => {
    const summary =
      data?.sandboxes.find((row) => row.id === sandbox.sandboxId) ?? null;
    return {
      sandboxId: sandbox.sandboxId,
      summary,
      ended: endedByHostId[sandbox.hostId] ?? null,
      // The list answered before this sandbox was seen and does not hold it:
      // it may simply predate it, so ask once more rather than wait for the
      // next tick.
      predatesSandbox:
        data !== null &&
        summary === null &&
        (readSentAt === null || readSentAt < seenAt[index]),
    };
  });
  // Which ones, not whether there are any: a sandbox that joins others the list
  // predates asks again even where their read failed.
  const predatedIds = known
    .filter((row) => row.predatesSandbox)
    .map((row) => row.sandboxId)
    .join(" ");
  const { refetch } = list;
  const client = useQueryClient();
  const reread = useEffectEvent((start: () => Promise<unknown>) =>
    withListTrigger(client, "sandbox-query:mismatch", start),
  );
  useEffect(() => {
    // A joined read can answer with an older send time and still owe a refresh.
    if (predatedIds !== "")
      void reread(() => refetch({ cancelRefetch: false }));
  }, [predatedIds, readSentAt, refetch]);
  // A row itself is asked for only once the list has answered without it and
  // nothing here already says how it ended.
  const ends = useSandboxEnds(
    known.map((row) => ({
      sandboxId: row.sandboxId,
      enabled:
        data !== null &&
        row.summary === null &&
        !row.predatesSandbox &&
        row.ended === null,
    })),
  );
  return known.map(({ summary, ended }, index) => {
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
    const answered = ends.at(index)?.data ?? null;
    return answered === null
      ? { kind: "unknown" }
      : { kind: "ended", end: answered };
  });
}
