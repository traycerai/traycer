import { useEffect, useState } from "react";
import { AppState } from "react-native";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS,
  sandboxEgressSubscribeServerFrameSchemaV11,
  type SandboxEgressEvent,
  type SandboxPolicyTarget,
} from "@traycer/protocol/host/sandbox-egress";
import type { SandboxGrantsSummary } from "@traycer/protocol/host/sandbox-secrets";
import { useStreamSupport } from "../../../create/stream-support";
import type { Cell, CellState } from "../cell";
import { useConnections } from "../inventory";

const METHOD = "host.sandbox.egress.subscribe";

/** The network policy a sandbox's gateway enforces, true for a short while. */
type AppliedPolicy = SandboxPolicyTarget & {
  readonly isFresh: () => boolean;
  readonly remainingMs: () => number;
};

export interface NetworkFacts {
  /** Oldest first. */
  readonly events: readonly SandboxEgressEvent[];
  readonly applied: AppliedPolicy | null;
}

const SILENT: NetworkFacts = { events: [], applied: null };

const sameBinding = (a: SandboxPolicyTarget, b: SandboxPolicyTarget) =>
  a.registrationGen === b.registrationGen &&
  a.bindingGeneration === b.bindingGeneration &&
  a.sharingGeneration === b.sharingGeneration;

const samePolicy = (a: SandboxPolicyTarget, b: SandboxPolicyTarget) =>
  a.policyRevision === b.policyRevision && sameBinding(a, b);

function withEvent(
  events: readonly SandboxEgressEvent[],
  incoming: SandboxEgressEvent,
): readonly SandboxEgressEvent[] {
  return events.some((event) => event.id === incoming.id)
    ? events
    : [...events, incoming].slice(-SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS);
}

/**
 * Follows what one awake sandbox's network does until the answer is called.
 *
 * A policy frame on its own proves nothing: it asks for a check, whose answer
 * holds for the time the host gives less the whole round trip. The policy is
 * let go while the app is away, since nobody could see it expire.
 */
export function followNetwork(
  client: Pick<IHostStreamClient<HostStreamRpcRegistry>, "subscribe">,
  changed: (facts: NetworkFacts) => void,
): () => void {
  let facts = SILENT;
  const put = (change: Partial<NetworkFacts>) => {
    facts = { ...facts, ...change };
    changed(facts);
  };

  const session = client.subscribe(METHOD, {});
  let live = true;
  let receiving = true;
  let snapshot = false;
  let away = AppState.currentState === "background";
  let checks = 0;
  let epoch = 0;
  let pending: {
    readonly check: number;
    readonly wall: number;
    readonly monotonic: number;
  } | null = null;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  const retire = () => {
    epoch += 1;
    pending = null;
    clearTimeout(expiry);
    if (facts.applied !== null) put({ applied: null });
  };

  const check = (hint: SandboxPolicyTarget | null) => {
    const { applied } = facts;
    // What was confirmed stands while the same policy is confirmed again.
    if (hint === null || !applied?.isFresh() || !samePolicy(applied, hint))
      retire();
    const version = session.getNegotiatedSchemaVersion();
    if (
      away ||
      !receiving ||
      !snapshot ||
      version?.major !== 1 ||
      version.minor < 1
    )
      return;
    checks += 1;
    pending = {
      check: checks,
      wall: Date.now(),
      monotonic: performance.now(),
    };
    session.sendClientFrame(
      { kind: "policyCheck", check: checks, hasBinaryPayload: false },
      null,
    );
  };

  const confirm = (
    answered: number,
    applied: SandboxPolicyTarget | null,
    lifetimeMs: number,
  ) => {
    const sent = pending;
    if (sent?.check !== answered) return;
    pending = null;
    if (applied === null || lifetimeMs === 0) {
      retire();
      return;
    }
    // The monotonic clock can stop while the phone sleeps, so both are read.
    const remainingMs = () => {
      const wall = Date.now() - sent.wall;
      const elapsed = performance.now() - sent.monotonic;
      return wall < 0 || elapsed < 0 ? 0 : lifetimeMs - Math.max(wall, elapsed);
    };
    if (facts.applied !== null && !samePolicy(facts.applied, applied)) retire();
    const accepted = epoch;
    const isFresh = () =>
      live && receiving && !away && epoch === accepted && remainingMs() > 0;
    if (!isFresh()) {
      retire();
      return;
    }
    put({ applied: { ...applied, isFresh, remainingMs } });
    clearTimeout(expiry);
    // A check still out may confirm it again, so only the policy is let go.
    expiry = setTimeout(
      () => put({ applied: null }),
      Math.max(0, remainingMs()),
    );
  };

  session.onServerFrame((envelope) => {
    if (!live) return;
    const parsed =
      sandboxEgressSubscribeServerFrameSchemaV11.safeParse(envelope);
    if (!parsed.success) {
      retire();
      return;
    }
    const frame = parsed.data;
    switch (frame.kind) {
      case "policy":
        if (frame.check !== undefined)
          confirm(frame.check, frame.applied, frame.remainingMs ?? 0);
        else if (frame.applied) check(frame.applied);
        else retire();
        return;
      case "snapshot":
        if (receiving) snapshot = true;
        retire();
        put({ events: frame.events });
        return;
      case "event":
        put({ events: withEvent(facts.events, frame.event) });
        return;
    }
  });
  session.onStatusChange((status, _reason, _cause, continuity) => {
    if (!live) return;
    receiving = status === "open";
    if (!receiving) {
      // A stream its host holds gets no second snapshot when it goes on.
      if (continuity !== "held") snapshot = false;
      retire();
    } else if (continuity === "continued") check(null);
  });
  const app = AppState.addEventListener("change", (state) => {
    if (state === "background") {
      away = true;
      retire();
    } else if (state === "active" && away) {
      away = false;
      check(null);
    }
  });

  return () => {
    live = false;
    clearTimeout(expiry);
    app.remove();
    session.close();
  };
}

/** What the network of one sandbox does. A null host asks nothing. */
export function useNetwork(hostId: string | null): NetworkFacts {
  const connections = useConnections();
  const held = hostId === null ? undefined : connections.get(hostId);
  const remote = held?.phase === "ready" ? held.remote : null;
  const client = remote?.streamClient ?? null;
  const served = useStreamSupport(remote, METHOD) !== "unsupported";
  const [seen, setSeen] = useState<{
    readonly client: typeof client;
    readonly facts: NetworkFacts;
  } | null>(null);
  useEffect(() => {
    if (client === null || !served) return;
    return followNetwork(client, (facts) => setSeen({ client, facts }));
  }, [client, served]);
  return seen !== null && seen.client === client && served
    ? seen.facts
    : SILENT;
}

type Grants = { readonly summary: SandboxGrantsSummary | null };

/**
 * Whether the policy a sandbox enforces is the one its secrets ask for now.
 * Only a read of the secrets that began after the policy was confirmed can say.
 */
export function usePolicyStatus(
  applied: AppliedPolicy | null,
  cell: Cell<Grants>,
  grants: Pick<CellState<Grants>, "data" | "failed" | "loading">,
): "applied" | "pending" | "unconfirmed" {
  const [checked, setChecked] = useState<AppliedPolicy | null>(null);
  useEffect(() => {
    if (!applied?.isFresh()) return;
    let live = true;
    void cell.reread().then(() => {
      if (live && applied.isFresh()) setChecked(applied);
    });
    return () => {
      live = false;
    };
  }, [applied, cell]);
  // While a renewal is read, the policy checked before stands for its own time.
  useEffect(() => {
    if (checked === null || checked === applied || !checked.isFresh()) return;
    const timer = setTimeout(
      () => setChecked((prior) => (prior === checked ? null : prior)),
      Math.max(0, checked.remainingMs()),
    );
    return () => clearTimeout(timer);
  }, [applied, checked]);
  const target = grants.data?.summary?.policyTarget ?? null;
  if (
    target === null ||
    !applied?.isFresh() ||
    !checked?.isFresh() ||
    !samePolicy(checked, applied) ||
    grants.failed ||
    (grants.loading && checked === applied) ||
    !sameBinding(applied, target) ||
    applied.policyRevision > target.policyRevision
  )
    return "unconfirmed";
  return applied.policyRevision === target.policyRevision
    ? "applied"
    : "pending";
}
