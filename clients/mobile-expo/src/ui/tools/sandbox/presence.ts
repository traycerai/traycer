import { fetchSandboxViaHttp } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useEffect, useMemo } from "react";
import { sandboxStateMoving } from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxEnd } from "@/lib/sandboxes/sandbox-status-row";
import type { ComputerClient } from "../../../client";
import { whileForeground } from "../../../live/directory/foreground";
import type { AccountReads } from "../../settings/accountReads";
import { Held, useCell, useHeld } from "../../settings/machine/cell";
import { fleetOf, sandboxAccess } from "../../settings/machine/fleet";

const MOVING_MS = 5_000;

/**
 * What the app can say about a sandbox it knows by id: listed now, listed by a
 * read that has since failed, destroyed, or nothing yet.
 */
export type SandboxPresence =
  | { readonly kind: "present"; readonly summary: SandboxSummary }
  | { readonly kind: "stale"; readonly summary: SandboxSummary }
  | { readonly kind: "ended"; readonly end: SandboxEnd }
  | { readonly kind: "unknown" };

const UNKNOWN: SandboxPresence = { kind: "unknown" };

/** How one account's sandboxes ended. Destroyed is final, so each is kept. */
class Ends {
  readonly known = new Held<ReadonlyMap<string, SandboxEnd>>(new Map());
  private readonly asking = new Set<string>();

  constructor(private readonly account: AccountReads) {}

  async ask(sandboxId: string): Promise<void> {
    if (this.asking.has(sandboxId) || this.known.get().has(sandboxId)) return;
    this.asking.add(sandboxId);
    try {
      const end = await readEnd(this.account, sandboxId);
      if (end !== null)
        this.known.set(new Map(this.known.get()).set(sandboxId, end));
    } finally {
      this.asking.delete(sandboxId);
    }
  }
}

const NO_ENDS = new Held<ReadonlyMap<string, SandboxEnd>>(new Map());
const endsByAccount = new WeakMap<AccountReads, Ends>();

function endsOf(computer: ComputerClient): Ends | null {
  const account = computer.accountReads;
  if (account === undefined) return null;
  const held = endsByAccount.get(account) ?? new Ends(account);
  endsByAccount.set(account, held);
  return held;
}

/** How it ended, or null for one that is not destroyed or not this person's. */
async function readEnd(
  account: AccountReads,
  sandboxId: string,
): Promise<SandboxEnd | null> {
  const { baseUrl, bearer, proxy } = await sandboxAccess(account);
  const result = await fetchSandboxViaHttp(baseUrl, bearer, proxy, sandboxId);
  if (result.kind !== "ok" || result.sandbox.state !== "destroyed") return null;
  const { operation, idleMinutes } = result.sandbox;
  return {
    cause: operation?.cause ?? "unknown",
    actor: operation?.actor ?? null,
    idleMinutes,
  };
}

/** When this app first drew each sandbox. An older list may predate it. */
const firstSeen = new Map<string, number>();

function firstSeenAt(sandboxId: string): number {
  const held = firstSeen.get(sandboxId) ?? Date.now();
  firstSeen.set(sandboxId, held);
  return held;
}

/** One answer per id, in order. */
export function useSandboxPresences(
  computer: ComputerClient,
  sandboxIds: readonly string[],
): readonly SandboxPresence[] {
  const list = useCell(fleetOf(computer).sandboxes);
  const { data, at, failed, refresh } = list;
  const ends = endsOf(computer);
  const known = useHeld(ends?.known ?? NO_ENDS);
  // Callers build the list as they draw; only its ids matter.
  const key = sandboxIds.join("\n");
  const { presences, moving, predated, unlisted } = useMemo(() => {
    const ids = key === "" ? [] : key.split("\n");
    const rows = new Map((data ?? []).map((row) => [row.id, row]));
    const absent = ids.filter((id) => !rows.has(id) && !known.has(id));
    return {
      presences: ids.map((id): SandboxPresence => {
        const summary = rows.get(id);
        if (summary !== undefined)
          return { kind: failed ? "stale" : "present", summary };
        const end = known.get(id);
        return end === undefined ? UNKNOWN : { kind: "ended", end };
      }),
      moving: ids.some((id) => {
        const row = rows.get(id);
        return (
          row !== undefined && (row.updating || sandboxStateMoving(row.state))
        );
      }),
      predated:
        data !== null && absent.some((id) => (at ?? 0) < firstSeenAt(id)),
      unlisted:
        data === null
          ? ""
          : absent.filter((id) => (at ?? 0) >= firstSeenAt(id)).join("\n"),
    };
  }, [key, data, at, failed, known]);

  useEffect(() => {
    if (moving) return whileForeground(() => void refresh(), MOVING_MS);
  }, [moving, refresh]);
  useEffect(() => {
    if (predated) void refresh();
  }, [predated, refresh]);
  useEffect(() => {
    if (unlisted === "" || ends === null) return;
    for (const id of unlisted.split("\n"))
      void ends.ask(id).catch(() => undefined);
  }, [unlisted, ends]);
  return presences;
}
