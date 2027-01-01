import { act, renderHook } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import {
  keepStagedAttempt,
  type PressAnswer,
  type StagedAttempt,
  useNoticeOrder,
  type NoticeInputs,
  useSendAnswer,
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
    useSendAnswer({
      answeringRef,
      surfaceKey: "press-orders",
      ownerId: null,
      currentDraftId: { current: null },
      createdDraftId: { current: null },
      mounted: { current: true },
      showRefusal: () => notices.push(draft),
      toastUnsent: () => {
        throw new Error("the composer is mounted");
      },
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
          creating: state.checking,
          placing: false,
        })
      )
        return null;
      const { answer, settle } = result.current(
        creating || state.checking ? "startup" : "staged",
        false,
      );
      state.checking = creating;
      const before = cancels;
      const read = {
        answer,
        lineage,
        cancels,
        cancelled: () => before !== cancels,
        samePicks: () => true,
      };
      attempt = read;
      if (
        keepStagedAttempt(read, null, {
          lineage,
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

// Exercise the inputs that write the shared notice. Multiple routes can
// reach the same writer. The mounted cases check their wiring and the DOM.
const writers = {
  creating: "send",
  replacement: "send",
  wake: "send",
  desktop: "send",
  credit: "live",
  computer: "host",
  intro: "host",
  deadline: "host",
  handoff: "host",
  once: "start",
  always: "start",
  manual: "start",
  automatic: "start",
  upload: "retry",
  opening: "retry",
  pack: "pack",
} as const;
const endings = ["settled", "pending", "dismissed"] as const;
type Ending = (typeof endings)[number];
type Writer = (typeof writers)[keyof typeof writers];

function reason(message: string) {
  return { kind: "refused" as const, message, action: null };
}

function noticeBox() {
  let input: NoticeInputs = {
    hostId: "host",
    accountId: "account",
    retryKey: null,
    retry: null,
    packKey: null,
    live: null,
    catalogue: null,
  };
  let checking = false;
  const { result, rerender, unmount } = renderHook(() =>
    useNoticeOrder(input, checking),
  );
  onTestFinished(unmount);
  function visible() {
    const { notice, source } = result.current;
    return source === "pack" ? input.packKey : (notice?.message ?? null);
  }
  function settle(writer: Writer, text: string, end: Ending) {
    const notice = reason(text);
    checking = checking || end === "pending";
    act(() => {
      switch (writer) {
        case "host":
          result.current.raise(notice);
          break;
        case "send":
          result.current.refuse(notice);
          break;
        case "live":
        case "start":
          input = { ...input, live: notice };
          if (writer === "start") result.current.raiseSendRefusal();
          else result.current.refuse("live");
          break;
        case "retry":
          input = { ...input, retryKey: text, retry: notice };
          break;
        case "pack":
          input = { ...input, packKey: text };
          break;
      }
      rerender();
    });
    if (end === "dismissed") act(result.current.dismiss);
  }
  function release() {
    checking = false;
    rerender();
  }
  return {
    refresh: (changes: Partial<NoticeInputs>) => {
      input = { ...input, ...changes };
      rerender();
    },
    settle,
    visible,
    release,
    dismiss: () => act(result.current.dismiss),
  };
}

it("shows the latest settled answer after each pair of writers and never restores a dismissed one", () => {
  const box = noticeBox();
  const checking = "Checking whether your message was sent. Please wait.";
  let count = 0;
  for (const [left, a] of Object.entries(writers))
    for (const [right, b] of Object.entries(writers)) {
      for (const first of endings)
        for (const second of endings) {
          count++;
          const before = left + "-first-" + count;
          const after = right + "-second-" + count;
          box.settle(a, before, first);
          const previous = first === "dismissed" ? null : before;
          expect(box.visible()).toBe(first === "pending" ? checking : previous);
          box.settle(b, after, second);
          const latest = second === "dismissed" ? null : after;
          const held = first === "pending" || second === "pending";
          expect(box.visible()).toBe(held ? checking : latest);
          box.release();
          expect(box.visible()).toBe(latest);
          box.dismiss();
          expect(box.visible()).toBeNull();
        }
    }
  expect(count).toBe(2304);
});

it("updates live advice without restoring an expired or dismissed answer", () => {
  const box = noticeBox();
  box.settle("send", "edited", "settled");
  box.settle("start", "credit", "settled");
  box.refresh({ live: reason("access") });
  expect(box.visible()).toBe("access");
  box.refresh({ live: undefined });
  expect(box.visible()).toBe("access");
  box.refresh({ hostId: "moved" });
  expect(box.visible()).toBe("access");
  box.refresh({ hostId: "host", live: null });
  box.refresh({ live: reason("credit") });
  expect(box.visible()).toBeNull();
  for (const field of ["hostId", "accountId"] as const) {
    box.settle("host", "refusal", "settled");
    box.refresh({ [field]: "other" });
    box.refresh({ [field]: field === "hostId" ? "host" : "account" });
    expect(box.visible()).toBeNull();
  }
  for (const source of ["retry", "pack"] as const) {
    box.settle(source, source, "dismissed");
    box.refresh({ catalogue: reason("Loading models") });
    expect(box.visible()).toBe("Loading models");
    box.refresh({ catalogue: null });
    expect(box.visible()).toBeNull();
  }
});
