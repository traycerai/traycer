import { expect, it } from "vitest";
import {
  localEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { SELECTION_AUTHORITY_CONTRACT_VERSION } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  chatEditorRecovery,
  type EditorWait,
  type EditorRecoveryInput,
} from "../chat-editor-recovery";

const hostId = localEntry.hostId;
const owner = { kind: "team", id: "team", name: "Team" } as const;
const local = { ...localEntry, owner };
const remote = { ...remoteEntry(hostId, null), owner };
const rows = {
  local,
  booting: {
    ...local,
    websocketUrl: null,
    transportDialability: "not-dialable",
  },
  missing: null,
  remote,
  stale: {
    ...remote,
    transportDialability: "not-dialable",
    remoteStatus: { ...remote.remoteStatus, connectivity: "offline" },
  },
} as const;
const editor = { draft: "kept words" };
type Wait = EditorWait<typeof editor>;
type Input = EditorRecoveryInput<typeof editor>;
type Signal = "on" | "off" | "loss" | "A" | "B" | "deadline";

// The outage signal has its own lifetime. Both replacements and expiry
// require a loss. No order between the two windows is assumed.
function* orders(prefix: Signal[], remaining: Signal[]): Generator<Signal[]> {
  if (remaining.length === 0) yield prefix;
  for (const event of remaining) {
    if (event === "off" && !prefix.includes("on")) continue;
    if (
      (event === "A" || event === "B" || event === "deadline") &&
      !prefix.includes("loss")
    )
      continue;
    yield* orders(
      [...prefix, event],
      remaining.filter((e) => e !== event),
    );
  }
}

async function startComputer() {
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
  return {
    authority,
    setOutage: (active: boolean) => {
      outage = active;
      for (const fn of listeners) fn(active);
    },
  };
}

function checkBoundaries(wait: Wait, input: Input, where: string) {
  for (const terminal of [
    { allowed: false, recoveries: [] },
    { allowed: false },
    { handle: null, sessionOpen: false },
  ]) {
    const ended = chatEditorRecovery(wait, { ...input, ...terminal });
    if (ended.keepShown || ended.deferRelay || ended.local)
      throw new Error(`Removal or denial kept the editor at ${where}`);
  }
  const replacement = { draft: "new editor" };
  const remounted = chatEditorRecovery(wait, { ...input, handle: replacement });
  if (remounted.deferRelay || remounted.local?.handle === editor)
    throw new Error(`Remount inherited a local identity at ${where}`);
}

interface Frame {
  readonly aOpen: boolean;
  readonly bOpen: boolean;
  readonly lost: boolean;
  readonly expired: boolean;
  readonly where: string;
}

function checkRow(wait: Wait, input: Input, frame: Frame) {
  const { aOpen, lost, expired, where } = frame;
  const next = chatEditorRecovery(wait, input);
  const blocked = !aOpen && input.entry !== local;
  const waiting = lost && !expired;
  const relay = input.entry === remote || input.entry === rows.stale;
  if (next.deferRelay !== (relay && (waiting || aOpen)))
    throw new Error(`Unexpected relay change at ${where}`);
  if (waiting && !next.keepShown)
    throw new Error(`Lost the original editor at ${where}`);
  if (waiting && blocked && next.held?.deadline !== 90_000)
    throw new Error(`Lost the original cutoff at ${where}`);
  if (next.fallback !== (expired && blocked && wait.held !== null))
    throw new Error(`Incorrect fallback at ${where}`);
  checkBoundaries(next, input, where);
  return next;
}

// Directory delivery can precede loss, occur between the selection and
// lease events, or follow either window's return. At each publication try
// every row from every distinct prior wait. Only the saved handle/team and
// pinned deadline survive a render, so identical states share the next step.
function visitRows(waits: Wait[], frame: Frame): Wait[] {
  const { leases, editorRecoveries } = useSelectionAuthorityStore.getState();
  const leaseReady =
    leases.find((lease) => lease.hostId === hostId)?.status === "ready";
  const distinct = new Map<number | undefined, Wait>();
  for (const wait of waits) {
    for (const [name, entry] of Object.entries(rows)) {
      const next = checkRow(
        wait,
        {
          hostId,
          handle: editor,
          entry,
          leaseReady,
          sessionOpen: frame.aOpen,
          allowed: true,
          recoveries: editorRecoveries,
        },
        {
          ...frame,
          where: `${frame.where}, row ${name}, A=${frame.aOpen}, B=${frame.bOpen}`,
        },
      );
      if (
        next.local?.handle !== editor ||
        next.local.handle.draft !== "kept words" ||
        next.local.teamId !== owner.id
      )
        throw new Error(`Unexpected local identity at ${frame.where}`);
      distinct.set(next.held?.deadline, next);
    }
  }
  return [...distinct.values()];
}

async function checkOrder(order: Signal[]) {
  const { authority, setOutage } = await startComputer();
  const first = chatEditorRecovery<typeof editor>(
    { local: null, held: null },
    {
      hostId,
      handle: editor,
      entry: local,
      leaseReady: true,
      sessionOpen: true,
      allowed: true,
      recoveries: [],
    },
  );
  const state = { aOpen: true, bOpen: false, lost: false, expired: false };
  let waits = visitRows([first], { ...state, where: "before loss" });
  for (const event of order) {
    const where = `${order.join(" ")} at ${event}`;
    switch (event) {
      case "on":
      case "off":
        setOutage(event === "on");
        break;
      case "loss":
        state.aOpen = false;
        state.lost = true;
        authority.loseSession(hostId);
        break;
      case "B":
        state.bOpen = true;
        authority.connectOtherWindowFirst(hostId);
        waits = visitRows(waits, {
          ...state,
          where: where + " selection before lease",
        });
        break;
      case "A":
        state.aOpen = true;
        authority.connectComputer(hostId);
        break;
      case "deadline":
        state.expired = true;
        authority.advance(90_000);
        break;
    }
    authority.advance(0);
    waits = visitRows(waits, { ...state, where });
  }
}

it("checks every recovery order with missing, booting, local, relay and stale relay rows", async () => {
  let count = 0;
  for (const order of orders([], ["on", "off", "loss", "B", "A", "deadline"])) {
    await checkOrder(order);
    count++;
  }
  expect(count).toBe(90);
});

it("never defers a sandbox, a different team, a different handle or a cold open", () => {
  const input = {
    hostId,
    handle: editor,
    leaseReady: true,
    sessionOpen: false,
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

it.each([
  { localAt: 60_000, demand: false },
  { localAt: 60_000, demand: true },
  { localAt: 70_000, demand: false },
  { localAt: 70_000, demand: true },
])(
  "keeps the local team draft when the endpoint is missing at $localAt ms (demand=$demand)",
  ({ localAt, demand }) => {
    const clock = createFakeAuthorityClock(0);
    const primary = fleetHost("primary", "remote");
    const here = { ...fleetHost(hostId, "local"), teamOwned: true };
    const away = { ...fleetHost(hostId, "remote"), teamOwned: true };
    const authority = createTestAuthority({
      clock,
      initialIdentityKey: "user",
      initialFleet: {
        identityGeneration: 0,
        localHostId: hostId,
        hosts: [primary, here],
      },
    });
    const { engine, fleet } = authority;
    const first = {
      hostId,
      sessionId: "local",
      transportKind: "local-ws",
      hostInstanceId: "one",
    } as const;
    const sibling = {
      hostId,
      sessionId: "remote",
      transportKind: "remote-relay",
      hostInstanceId: "two",
    } as const;
    let wait: Wait = { local: null, held: null };
    const render = (entry: Input["entry"], sessionOpen: boolean) => {
      const snapshot = engine.snapshot();
      const result = chatEditorRecovery(wait, {
        hostId,
        handle: editor,
        entry,
        sessionOpen,
        allowed: true,
        leaseReady: snapshot.leases.some(
          (l) => l.hostId === hostId && l.status === "ready",
        ),
        recoveries: snapshot.editorRecoveries ?? [],
      });
      wait = result;
      return result;
    };
    try {
      const a = engine.attach("A", {
        attachSeq: engine.allocateAttachSeq("A"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [
          first,
          {
            hostId: primary.hostId,
            sessionId: "primary",
            transportKind: "remote-relay",
          },
        ],
      });
      if (!a.ok) throw Error("Expected first window");
      render(local, true);
      engine.ingestEvidence("A", a.incarnationId, {
        ...first,
        kind: "session",
        transition: "lost",
        at: clock.now(),
      });
      expect(render(rows.booting, false).held?.deadline).toBe(90_000);
      clock.advance(1000);
      fleet.publish(0, null, [primary, away]);
      const b = engine.attach("B", {
        attachSeq: engine.allocateAttachSeq("B"),
        callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        liveSessions: [sibling],
      });
      if (!b.ok) throw Error("Expected second window");
      expect(render(remote, false).deferRelay).toBe(true);
      clock.schedule(localAt - clock.now(), () =>
        fleet.publish(0, hostId, [primary, here]),
      );
      clock.advance(60_000);
      engine.ingestEvidence("B", b.incarnationId, {
        ...sibling,
        kind: "session",
        transition: "lost",
        at: clock.now(),
        idleRetirement: true,
      });
      if (demand)
        engine.ingestEvidence("A", a.incarnationId, {
          kind: "relay-demand",
          hostId,
          at: clock.now(),
        });
      expect(
        render(localAt > clock.now() ? remote : rows.booting, false).keepShown,
      ).toBe(true);
      clock.advance(89_999 - clock.now());
      const before = render(rows.booting, false);
      expect(before.keepShown).toBe(true);
      expect(before.local?.handle).toBe(editor);
      expect(before.held?.deadline).toBe(90_000);
      clock.advance(1);
      expect(render(rows.booting, false).fallback).toBe(true);
    } finally {
      authority.dispose();
    }
  },
);
