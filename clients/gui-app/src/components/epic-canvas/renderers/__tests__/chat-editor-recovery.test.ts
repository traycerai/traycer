import { expect, it } from "vitest";
import {
  localEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { SelectionAuthoritySnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  chatEditorRecovery,
  type EditorWait,
  type EditorRecoveryInput,
} from "../chat-editor-recovery";

const hostId = localEntry.hostId;
const owner = { kind: "team", id: "team", name: "Team" } as const;
const local = { ...localEntry, owner };
const remote = { ...remoteEntry(hostId, null), owner };
const editor = { draft: "kept words" };

type Signal = "on" | "off" | "loss" | "A" | "B" | "deadline";
type Row = "gone" | "remote" | "local";
type Step = Signal | Row;

// The signal has its own lifetime. Either window can authenticate first,
// on either side of the signal clearing or of the original deadline.
function* orders(prefix: Step[], remaining: Step[]): Generator<Step[]> {
  if (remaining.length === 0) yield prefix;
  for (const event of remaining) {
    if (event === "off" && !prefix.includes("on")) continue;
    if (
      event !== "on" &&
      event !== "off" &&
      event !== "loss" &&
      !prefix.includes("loss")
    )
      continue;
    if (
      event === "local" &&
      (remaining.includes("gone") || remaining.includes("remote"))
    )
      continue;
    yield* orders(
      [...prefix, event],
      remaining.filter((e) => e !== event),
    );
  }
}

async function authorityTrace(events: Signal[]) {
  const listeners = new Set<(active: boolean) => void>();
  let outage = false;
  const authority = mountTestSelectionAuthority({
    hosts: [{ ...fleetHost(hostId, "local"), teamOwned: true }],
    localHostId: hostId,
    readyComputers: [hostId],
    authenticatedSessions: true,
    localHostEnsure: { ensureReady: () => Promise.resolve({ ok: true }) },
    localHostOutage: {
      inExpectedOutage: () => outage,
      onChanged: (fn) => {
        listeners.add(fn);
        return { dispose: () => listeners.delete(fn) };
      },
    },
  });
  await Promise.resolve();
  const snapshots = [authority.snapshot()];
  for (const event of events) {
    switch (event) {
      case "on":
      case "off":
        outage = event === "on";
        for (const fn of listeners) fn(outage);
        break;
      case "loss":
        authority.loseSession(hostId);
        break;
      case "B":
        authority.connectOtherWindowFirst(hostId);
        break;
      case "A":
        authority.connectComputer(hostId);
        break;
      case "deadline":
        authority.advance(90_000);
        break;
    }
    snapshots.push(authority.snapshot());
  }
  return snapshots;
}

function isSignal(event: Step): event is Signal {
  return event !== "gone" && event !== "remote" && event !== "local";
}

function checkBoundaries(
  wait: EditorWait<typeof editor>,
  input: EditorRecoveryInput<typeof editor>,
  order: Step[],
) {
  if ((!input.ready || input.entry !== local) && wait.held?.deadline !== 90_000)
    throw new Error(`Changed the cutoff in ${order.join(" ")}`);
  for (const terminal of [
    { allowed: false },
    { recoveries: [] },
    { handle: null },
  ]) {
    const ended = chatEditorRecovery(wait, { ...input, ...terminal });
    if (ended.keepShown || ended.deferRelay)
      throw new Error(`Terminal event kept the editor in ${order.join(" ")}`);
  }
}

function checkStep(
  wait: EditorWait<typeof editor>,
  input: EditorRecoveryInput<typeof editor>,
  event: { active: boolean; step: Step | "initial"; order: Step[] },
) {
  const { active, step, order } = event;
  const next = chatEditorRecovery(wait, input);
  if (
    next.keepShown !== active ||
    next.deferRelay !== (active && input.entry === remote)
  )
    throw new Error(
      `Wrong wait or relay switch at ${step} in ${order.join(" ")}`,
    );
  if (active) {
    if (
      next.local?.handle !== editor ||
      next.local.handle.draft !== "kept words"
    )
      throw new Error(`Lost the editor at ${step} in ${order.join(" ")}`);
    checkBoundaries(next, input, order);
  }
  if (step === "deadline" && input.entry === remote && !next.relayExpired)
    throw new Error(`No fallback at expiry in ${order.join(" ")}`);
  return next;
}

function checkOrder(order: Step[], snapshots: SelectionAuthoritySnapshot[]) {
  let wait: EditorWait<typeof editor> = { local: null, held: null };
  let entry: typeof local | typeof remote | null = local;
  let index = 0;
  let active = false;
  for (const step of ["initial", ...order] as const) {
    if (step === "gone") entry = null;
    else if (step === "remote") entry = remote;
    else if (step === "local") entry = local;
    else if (step !== "initial") index++;
    if (step === "loss") active = true;
    if (step === "deadline") active = false;
    const snapshot = snapshots[index];
    const ready =
      snapshot.leases.find((lease) => lease.hostId === hostId)?.status ===
      "ready";
    const input = {
      hostId,
      handle: editor,
      ready,
      entry,
      allowed: true,
      recoveries: snapshot.editorRecoveries ?? [],
    };
    wait = checkStep(wait, input, { active, step, order });
  }
}

it("keeps the original editor through every interleaving of session loss, local outage, discovery, two returns and expiry", async () => {
  // The renderer's row changes independently of the shared authority.
  // Replay each real authority trace across all its directory orderings.
  const traces = new Map<string, SelectionAuthoritySnapshot[]>();
  let count = 0;
  for (const order of orders(
    [],
    ["on", "off", "loss", "gone", "remote", "local", "B", "A", "deadline"],
  )) {
    const signals = order.filter(isSignal);
    const key = signals.join(" ");
    let snapshots = traces.get(key);
    if (!snapshots) {
      snapshots = await authorityTrace(signals);
      traces.set(key, snapshots);
    }
    checkOrder(order, snapshots);
    count++;
  }
  expect(traces.size).toBe(90);
  expect(count).toBe(8640);
});

it("never defers a sandbox, a different team, a different handle or a cold open", () => {
  const input = {
    hostId,
    handle: editor,
    ready: true,
    allowed: true,
    entry: local,
    recoveries: [{ hostId, deadline: 90_000 }],
  };
  const current = chatEditorRecovery({ local: null, held: null }, input);
  for (const change of [
    { entry: { ...remote, owner: { ...owner, id: "other" } } },
    { entry: { ...remote, sandbox: sandboxFacts(owner.id) } },
    { entry: remote, handle: { ...editor } },
    { entry: remote, handle: null },
  ]) {
    expect(
      chatEditorRecovery(current, { ...input, ...change }).deferRelay,
    ).toBe(false);
  }
});
