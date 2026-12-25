import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS,
  type SandboxEgressEvent,
} from "@traycer/protocol/host/sandbox-egress";
import { followNetwork, type NetworkFacts } from "../egress";

const app = vi.hoisted(() => ({
  currentState: "active",
  listeners: new Set<(state: string) => void>(),
}));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return app.currentState;
    },
    addEventListener: (_: string, listener: (state: string) => void) => {
      app.listeners.add(listener);
      return { remove: () => app.listeners.delete(listener) };
    },
  },
}));
// Finding the connection draws on the settings pages; the stream does not.
vi.mock("../../inventory", () => ({}));

const policy = {
  policyRevision: 4,
  bindingGeneration: 1,
  sharingGeneration: 1,
  registrationGen: 1,
};
const event = (id: string): SandboxEgressEvent => ({
  kind: "egress.teardown",
  id,
  at: 1_000,
  emitter: "gateway",
  untrusted: false,
  route: "route-1",
  reason: "drain",
});

let facts: NetworkFacts;
let session: FakeStreamSession;
let stop: () => void;

const send = (frame: {
  readonly kind: string;
  readonly [field: string]: unknown;
}) => session.emit({ ...frame, hasBinaryPayload: false }, null);
const snapshot = (events: readonly SandboxEgressEvent[]) =>
  send({ kind: "snapshot", events });
const checks = () => session.framesOfKind("policyCheck");
/** Answers the newest check with the policy the host enforces. */
const confirm = (applied: typeof policy, remainingMs: number) =>
  send({
    kind: "policy",
    applied,
    remainingMs,
    check: checks().at(-1)?.check,
  });
const turnTo = (state: string) => {
  app.currentState = state;
  for (const listener of app.listeners) listener(state);
};

beforeEach(() => {
  vi.useFakeTimers();
  app.currentState = "active";
  app.listeners.clear();
  facts = { events: [], applied: null };
  const client = new FakeStreamClient(true);
  stop = followNetwork(client, (next) => {
    facts = next;
  });
  const [opened] = client.sessions;
  assert(opened !== undefined);
  session = opened;
  session.negotiatedSchemaVersion = { major: 1, minor: 1 };
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

it("holds each event once, and no more than a snapshot would carry", () => {
  snapshot([event("a"), event("b")]);
  send({ kind: "event", event: event("b") });
  send({ kind: "event", event: event("c") });
  expect(facts.events.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  for (let n = 0; n < SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS; n += 1)
    send({ kind: "event", event: event(`more-${n}`) });
  expect(facts.events).toHaveLength(SANDBOX_EGRESS_SNAPSHOT_MAX_EVENTS);
  expect(facts.events[0]?.id).toBe("more-0");
});

it("trusts a policy only once a check of it is answered, and for the time given less the trip", () => {
  snapshot([]);
  send({ kind: "policy", applied: policy });
  expect(facts.applied).toBeNull();
  vi.advanceTimersByTime(1_000);
  confirm(policy, 5_000);
  expect(facts.applied?.policyRevision).toBe(4);
  expect(facts.applied?.remainingMs()).toBe(4_000);
  vi.advanceTimersByTime(4_000);
  expect(facts.applied).toBeNull();
});

it("keeps a confirmed policy while it is renewed, and drops it for another", () => {
  snapshot([]);
  send({ kind: "policy", applied: policy });
  confirm(policy, 5_000);
  vi.advanceTimersByTime(4_000);
  send({ kind: "policy", applied: policy });
  expect(facts.applied?.isFresh()).toBe(true);
  // The first one runs out while its renewal is still out.
  vi.advanceTimersByTime(1_500);
  expect(facts.applied).toBeNull();
  confirm(policy, 5_000);
  expect(facts.applied?.remainingMs()).toBe(3_500);
  send({ kind: "policy", applied: { ...policy, policyRevision: 5 } });
  expect(facts.applied).toBeNull();
});

it("lets the policy go while the app is away and checks it again after", () => {
  snapshot([]);
  send({ kind: "policy", applied: policy });
  confirm(policy, 60_000);
  const held = facts.applied;
  turnTo("background");
  expect(facts.applied).toBeNull();
  expect(held?.isFresh()).toBe(false);
  turnTo("active");
  expect(checks()).toHaveLength(2);
  confirm(policy, 60_000);
  expect(facts.applied?.isFresh()).toBe(true);
});

it("asks for no check of a host that cannot answer one", () => {
  session.negotiatedSchemaVersion = { major: 1, minor: 0 };
  snapshot([event("a")]);
  send({ kind: "policy", applied: policy });
  expect(checks()).toHaveLength(0);
  expect(facts).toEqual({ events: [event("a")], applied: null });
});

it("keeps its place in a stream its host held, and starts over otherwise", () => {
  snapshot([]);
  session.emitContinuityStatus("reconnecting", "held");
  session.emitContinuityStatus("open", "continued");
  expect(checks()).toHaveLength(1);
  session.emitStatus("reconnecting");
  session.emitStatus("open");
  send({ kind: "policy", applied: policy });
  // No new snapshot has come, so nothing says this is the current policy.
  expect(checks()).toHaveLength(1);
});

it("closes its stream", () => {
  stop();
  expect(session.closed).toBe(true);
  expect(app.listeners.size).toBe(0);
});
