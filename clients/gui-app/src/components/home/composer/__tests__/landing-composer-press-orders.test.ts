import { renderHook } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import {
  keepStagedAttempt,
  type PressAnswer,
  type StagedAttempt,
  useStagedSendAnswer,
} from "../landing-send-answer";

const flags = [false, true] as const;
const changes = (["same", "replace", "switch"] as const).flatMap((stage) =>
  flags.flatMap((cancel) =>
    flags.flatMap((edit) =>
      flags.map((creating) => ({ stage, cancel, edit, creating })),
    ),
  ),
);
const pairs = [
  [0, 1],
  [1, 0],
];
const triples = pairs.flatMap((pair) =>
  [0, 1, 2].map((index) => pair.toSpliced(index, 0, 2)),
);

const starts = flags.flatMap((team) =>
  flags.flatMap((creating) =>
    flags.map((allowed) => ({ team, creating, allowed })),
  ),
);
type Order = (typeof starts)[number] & {
  steps: (typeof changes)[number][];
  release: number[];
};

function* orders(): Generator<Order> {
  for (const first of starts)
    for (const second of changes) {
      for (const release of pairs) yield { ...first, steps: [second], release };
      for (const third of changes)
        for (const release of triples)
          yield { ...first, steps: [second, third], release };
    }
}

function checkOutcome(
  order: Order,
  last: string,
  sent: string[],
  notices: string[],
) {
  if (
    (!order.allowed && sent.length !== 0) ||
    sent.length + notices.length !== 1 ||
    (sent[0] ?? notices[0]) !== last
  )
    throw new Error(JSON.stringify({ order, sent, notices, last }));
}

function makeComposer() {
  const answeringRef: { current: PressAnswer | null } = { current: null };
  const notices: string[] = [];
  let draft = "";
  const { result, unmount } = renderHook(() =>
    useStagedSendAnswer({
      answeringRef,
      surfaceKey: "press-orders",
      ownerId: null,
      currentDraftId: { current: null },
      createdDraftId: { current: null },
      mounted: { current: true },
      showRefusal: () => notices.push(draft),
      showChecking: () => {
        throw new Error("no pending record in this table");
      },
    }),
  );

  onTestFinished(unmount);

  // Model stage identity, edits and held reads without mounting the whole UI.
  // Use the real admission decision and the real settlement callback.
  return (order: Order) => {
    let lineage = { team: order.team };
    let cancels = 0;
    const state = { checking: false };
    let attempt: StagedAttempt | null = null;
    draft = "original";
    notices.length = 0;
    const sent: string[] = [];
    const press = (creating: boolean) => {
      if (
        keepStagedAttempt(attempt, answeringRef.current, {
          lineage,
          cancels,
          creating: state.checking,
          placing: false,
        })
      )
        return null;
      const { answer, settle } = result.current(creating || state.checking);
      state.checking = creating;
      const read = { answer, lineage, cancels, samePicks: () => true };
      attempt = read;
      if (
        keepStagedAttempt(read, null, {
          lineage,
          cancels,
          creating: false,
          placing: false,
        })
      )
        throw new Error("An unregistered press cannot keep the slot");
      const content = draft;
      return () => {
        const active = attempt === read && answeringRef.current === answer;
        const deliver =
          active &&
          order.allowed &&
          read.lineage === lineage &&
          read.cancels === cancels &&
          draft === content;
        if (active) attempt = null;
        if (deliver) sent.push(content);
        settle(deliver);
      };
    };
    const reads = [press(order.creating)];
    for (const step of order.steps) {
      const shouldKeep =
        !state.checking && !step.cancel && step.stage === "same";
      if (step.edit) draft += "!";
      if (step.cancel) cancels++;
      if (step.stage !== "same")
        lineage = {
          team: step.stage === "switch" ? !lineage.team : lineage.team,
        };
      const next = press(step.creating);
      if ((next === null) !== shouldKeep)
        throw new Error("Unexpected admission " + JSON.stringify(order));
      reads.push(next);
    }
    const last = draft;
    for (const index of order.release) reads[index]?.();
    checkOutcome(order, last, sent, notices);
    if (answeringRef.current !== null) throw new Error("Press did not settle");
    // A late callback cannot change the settled result.
    for (const release of reads) release?.();
    checkOutcome(order, last, sent, notices);
  };
}

it("delivers the last message or answers once in every order of two or three overlapping Sends", () => {
  const run = makeComposer();
  let count = 0;
  for (const order of orders()) {
    run(order);
    count++;
  }
  expect(count).toBe(28032);
});
