import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  timesTold,
  type PressAt,
  type PressKind,
  nativeContact,
  PRESS_KINDS,
  type ScheduleEvent,
  type NamedEvent,
  isPress,
  LETTER_CHARACTER,
  carriesCharacter,
  type HostAnswer,
  type ScheduleWorld,
  newWorld,
  wireOf,
  settle,
  parseWire,
  runSchedule,
  expectOneOrder,
  type WorldStep,
  runSteps,
  freshFrame,
  expectFreshPressRestoresTyping,
  INERT_CONTACTS,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

/** A native contact that travels past the tap slop and lifts. */
const nativeDrag: PressAt = (mounted, point) => {
  const touch = nativeContact(point);
  const far = { clientX: point.clientX + 40, clientY: point.clientY };
  fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
  fireEvent.pointerMove(mounted.overlay, { ...touch, ...far, buttons: 1 });
  fireEvent.pointerUp(mounted.overlay, { ...touch, ...far, buttons: 0 });
};

/** A native contact the platform cancels. */
const nativeCancel: PressAt = (mounted, point) => {
  const touch = nativeContact(point);
  fireEvent.pointerDown(mounted.overlay, { ...touch, buttons: 1 });
  fireEvent.pointerCancel(mounted.overlay, touch);
};

/** Native contacts that cannot act as a tap, held and dropped like a press but losing nothing. */
const [, NATIVE_TAP_KIND] = PRESS_KINDS;
const INERT_NATIVE_KINDS: readonly PressKind[] = [
  {
    ...NATIVE_TAP_KIND,
    name: "a native drag",
    press: nativeDrag,
    movesFocus: false,
  },
  {
    ...NATIVE_TAP_KIND,
    name: "a native cancel",
    press: nativeCancel,
    movesFocus: false,
  },
];

/**
 * Every order in which `events` can happen when each `[earlier, later]` pair
 * in `before` holds and `allowed` accepts the whole order. Plain recursion over
 * the events not yet placed whose predecessors all are.
 */
function validOrders<E extends string>(
  events: readonly E[],
  before: ReadonlyArray<readonly [E, E]>,
  allowed: (order: readonly E[]) => boolean,
): E[][] {
  const orders: E[][] = [];
  const place = (placed: readonly E[], remaining: readonly E[]): void => {
    if (remaining.length === 0) {
      if (allowed(placed)) orders.push([...placed]);
      return;
    }
    for (const event of remaining) {
      const ready = before.every(
        ([earlier, later]) => later !== event || placed.includes(earlier),
      );
      if (!ready) continue;
      place(
        [...placed, event],
        remaining.filter((other) => other !== event),
      );
    }
  };
  place([], events);
  return orders;
}

/** One `it.each` row per order, named by the order itself. */
function orderRows<E extends string>(
  orders: readonly E[][],
): Array<{ readonly name: string; readonly order: readonly E[] }> {
  return orders.map((order) => ({ name: order.join(" → "), order }));
}

const SCHEDULE_EVENTS: readonly ScheduleEvent[] = [
  "letter",
  "nontext",
  "backspace",
  "pressB",
  "pressC",
  "answer",
  "sampleA",
  "sampleB",
  "grant",
  "reconnect",
];

const SCHEDULE_BEFORE: ReadonlyArray<readonly [ScheduleEvent, ScheduleEvent]> =
  [
    ["letter", "answer"],
    ["reconnect", "grant"],
    ["pressB", "pressC"],
  ];

/** Every subset of `events` of `size`, as the order they appear in `events`. */
function subsetsOf<E>(events: readonly E[], size: number): E[][] {
  if (size === 0) return [[]];
  return events.flatMap((event, index) =>
    subsetsOf(events.slice(index + 1), size - 1).map((rest) => [
      event,
      ...rest,
    ]),
  );
}

function scheduleOrders(): ScheduleEvent[][] {
  const small = [3, 4].flatMap((size) => subsetsOf(SCHEDULE_EVENTS, size));
  const large = subsetsOf(SCHEDULE_EVENTS, 5).filter(
    (subset) =>
      subset.includes("letter") &&
      subset.includes("pressB") &&
      subset.includes("reconnect") &&
      subset.includes("grant"),
  );
  return [...small, ...large]
    .filter(
      (subset) =>
        subset.includes("pressB") &&
        (!subset.includes("answer") || subset.includes("letter")) &&
        (!subset.includes("grant") || subset.includes("reconnect")) &&
        (!subset.includes("pressC") || subset.includes("pressB")),
    )
    .flatMap((subset) =>
      validOrders(
        subset,
        SCHEDULE_BEFORE.filter(
          ([earlier, later]) =>
            subset.includes(earlier) && subset.includes(later),
        ),
        () => true,
      ),
    );
}

/**
 * Orders where access falls to `none` and may return, with a reconnect and the
 * host's answer to it somewhere among them, so a revocation can arrive while
 * access is `none`.
 */
function accessOrders(): NamedEvent[][] {
  const required: NamedEvent[] = ["pressB", "reconnect", "grant", "accessNone"];
  const pool: NamedEvent[] = ["letter", "nontext", "pressC", "accessAll"];
  const extras = [
    ...[0, 1].flatMap((size) => subsetsOf(pool, size)),
    ["accessAll", "letter"] satisfies NamedEvent[],
  ];
  return extras.flatMap((extra) => {
    const events = [...required, ...extra];
    const before: Array<readonly [NamedEvent, NamedEvent]> = [
      ["reconnect", "grant"],
      ["accessNone", "accessAll"],
      ["pressB", "pressC"],
    ];
    const kept = before.filter(
      ([earlier, later]) => events.includes(earlier) && events.includes(later),
    );
    return validOrders(events, kept, () => true);
  });
}

/**
 * Two letters before a press (the second while the first's read is
 * outstanding), a stream loss, a third letter wherever it can fall after the
 * press, and the host's answer to the redial.
 */
function lossOrders(third: "letterX" | "imeLetterX"): NamedEvent[][] {
  const events: NamedEvent[] = [
    "letter",
    "letterM",
    "pressB",
    "streamLoss",
    "streamOpen",
    "grant",
    third,
  ];
  const before: Array<readonly [NamedEvent, NamedEvent]> = [
    ["letter", "letterM"],
    ["letterM", "pressB"],
    ["pressB", "streamLoss"],
    ["streamLoss", "streamOpen"],
    ["streamOpen", "grant"],
    ["pressB", third],
  ];
  return validOrders(events, before, () => true);
}

/** Typed letters, a tap behind them, a same-document URL update, and the read's answer. */
function urlOrders(): NamedEvent[][] {
  const events: NamedEvent[] = [
    "letter",
    "letterM",
    "pressB",
    "urlUpdate",
    "answer",
    "letterX",
  ];
  const before: Array<readonly [NamedEvent, NamedEvent]> = [
    ["letter", "letterM"],
    ["letterM", "pressB"],
    ["letter", "answer"],
    ["pressB", "letterX"],
    ["pressB", "urlUpdate"],
  ];
  return validOrders(events, before, () => true);
}

/** The same, with the stream lost after the update and the resume answered. */
function urlRedialOrders(): NamedEvent[][] {
  const events: NamedEvent[] = [
    "letter",
    "letterM",
    "pressB",
    "urlUpdate",
    "streamLoss",
    "streamOpen",
    "grant",
    "letterX",
  ];
  const before: Array<readonly [NamedEvent, NamedEvent]> = [
    ["letter", "letterM"],
    ["letterM", "pressB"],
    ["pressB", "urlUpdate"],
    ["urlUpdate", "streamLoss"],
    ["streamLoss", "streamOpen"],
    ["streamOpen", "grant"],
    ["pressB", "letterX"],
  ];
  return validOrders(events, before, () => true);
}

interface ScheduleRow {
  readonly name: string;
  readonly kind: PressKind;
  readonly answer: HostAnswer;
  readonly order: readonly NamedEvent[];
}

/** The host's three answers matter only to an order that reconnects. */
function scheduleRows(): ScheduleRow[] {
  const answers: readonly HostAnswer[] = ["honoured", "declined", "revoked"];
  const [translated] = PRESS_KINDS;
  const row = (
    kind: PressKind,
    answer: HostAnswer,
    name: string,
    order: readonly NamedEvent[],
  ): ScheduleRow => ({
    name: `${kind === translated ? "" : `${kind.name} · `}${answer} · ${name}`,
    kind,
    answer,
    order,
  });
  // Every reconnecting order runs on every answer: which orders a declined
  // resume changes is not decided here.
  const answersFor = (order: readonly NamedEvent[]): readonly HostAnswer[] =>
    order.includes("reconnect") ? answers : answers.slice(0, 1);
  const generic = orderRows(scheduleOrders()).flatMap(({ name, order }) =>
    answersFor(order).map((answer) => row(translated, answer, name, order)),
  );
  const withAccess = orderRows(accessOrders()).flatMap(({ name, order }) =>
    (["honoured", "revoked"] as const).map((answer) =>
      row(translated, answer, name, order),
    ),
  );
  const loss = [
    ...orderRows(lossOrders("letterX")),
    ...orderRows(lossOrders("imeLetterX")),
  ];
  const heldKinds = [...PRESS_KINDS, ...INERT_NATIVE_KINDS];
  const withLoss = heldKinds.flatMap((kind) =>
    loss.flatMap(({ name, order }) =>
      answers.map((answer) => row(kind, answer, name, order)),
    ),
  );
  const withUrl = heldKinds.flatMap((kind) => [
    ...orderRows(urlOrders()).map(({ name, order }) =>
      row(kind, "honoured", name, order),
    ),
    ...orderRows(urlRedialOrders()).flatMap(({ name, order }) =>
      answers.map((answer) => row(kind, answer, name, order)),
    ),
  ]);
  return [...generic, ...withAccess, ...withLoss, ...withUrl];
}

/**
 * A contact that could not tap costs the person no typing: every letter made
 * once the claim it was held for has ended (a URL update) and, after a lost
 * stream, resumed reaches the page.
 */
function expectNoTypingLostToInertContact(
  order: readonly NamedEvent[],
  world: ScheduleWorld,
): void {
  const claimEnd = order.includes("streamLoss")
    ? order.indexOf("grant")
    : order.indexOf("urlUpdate");
  const owed = order.slice(claimEnd + 1).flatMap((event) => {
    const character = LETTER_CHARACTER[event];
    return character === undefined ? [] : [`letter:${character}`];
  });
  const reached = parseWire(wireOf(world)).units.map((unit) => unit.identity);
  for (const identity of owed) expect(reached).toContain(identity);
}

describe("a Backspace made after a reconnect, before B, with no letter typed", () => {
  const ORDER: readonly NamedEvent[] = [
    "reconnect",
    "backspace",
    "pressB",
    "grant",
  ];
  const [translated] = PRESS_KINDS;
  const unitsOf = (world: ScheduleWorld): string[] =>
    parseWire(wireOf(world)).units.map((unit) => unit.identity);

  it("goes before B when the host honours the resume", () => {
    const { world } = runSchedule(translated, "honoured", ORDER);
    expect(unitsOf(world)).toEqual(["backspace", "pressB"]);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
  });

  it("is dropped, and told once, when the host declines the resume, while B is sent", () => {
    const { world } = runSchedule(translated, "declined", ORDER);
    expect(unitsOf(world)).toEqual(["pressB"]);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
  });
});

describe("the page receives what the person did, in the order they did it", () => {
  const rows = scheduleRows();
  it.each(
    rows.filter(({ kind, answer }) => kind.movesFocus || answer !== "honoured"),
  )("$name", ({ kind, answer, order }) => {
    expectOneOrder(order, runSchedule(kind, answer, order));
  });

  it.each(
    rows.filter(
      ({ kind, answer }) => !kind.movesFocus && answer === "honoured",
    ),
  )("$name: the contact costs no typing", ({ kind, answer, order }) => {
    const run = runSchedule(kind, answer, order);
    expectNoTypingLostToInertContact(order, run.world);
    expectOneOrder(order, run);
  });
});

type InertMixEvent =
  | "letter"
  | "letterM"
  | "letterX"
  | "pressB"
  | "streamLoss"
  | "streamOpen"
  | "grant"
  | "swipe"
  | "swipeAgain";

/**
 * Two letters, a tap at B that waits behind them and is lost with the stream,
 * a letter typed after it, the redial and the host's answer, and two inert
 * contacts that can fall anywhere after the first letter: before the loss,
 * while the grant is pending or after it.
 */
function inertMixOrders(): InertMixEvent[][] {
  const events: InertMixEvent[] = [
    "letter",
    "letterM",
    "pressB",
    "streamLoss",
    "streamOpen",
    "grant",
    "letterX",
    "swipe",
    "swipeAgain",
  ];
  const before: Array<readonly [InertMixEvent, InertMixEvent]> = [
    ["letter", "letterM"],
    ["letterM", "pressB"],
    ["pressB", "streamLoss"],
    ["streamLoss", "streamOpen"],
    ["streamOpen", "grant"],
    ["pressB", "letterX"],
    ["letter", "swipe"],
    ["swipe", "swipeAgain"],
  ];
  return validOrders(events, before, () => true);
}

function runInertMix(
  gesture: readonly WorldStep[],
  order: readonly InertMixEvent[],
): ScheduleWorld {
  const world = newWorld(NATIVE_TAP_KIND, "honoured");
  const contact: WorldStep = (target) => runSteps(target, gesture);
  const actions: Record<InertMixEvent, WorldStep> = {
    letter: "letter",
    letterM: "letterM",
    letterX: "letterX",
    pressB: "pressB",
    streamLoss: "streamLoss",
    streamOpen: (target) => runSteps(target, ["streamOpen", freshFrame]),
    grant: "grant",
    swipe: contact,
    swipeAgain: contact,
  };
  runSteps(
    world,
    order.map((event) => actions[event]),
  );
  settle(world);
  return world;
}

describe("an inert contact on either side of a lost tap", () => {
  const rows = INERT_CONTACTS.flatMap((contact) =>
    orderRows(inertMixOrders()).map(
      ({
        name,
        order,
      }): {
        readonly name: string;
        readonly gesture: readonly WorldStep[];
        readonly order: readonly InertMixEvent[];
      } => ({
        name: `${contact.name} · ${name}`,
        gesture: contact.steps,
        order,
      }),
    ),
  );

  it.each(rows)("$name", ({ gesture, order }) => {
    const world = runInertMix(gesture, order);
    const wire = wireOf(world);
    const parsed = parseWire(wire);
    expect(parsed.faults).toEqual([]);
    const reached = parsed.units.map((unit) => unit.identity);
    // Identified typing keeps its field whatever contacts surround it.
    expect(reached).toContain("letter:k");
    expect(reached).toContain("letter:m");
    // The tap was lost, and no contact that cannot tap restores typing.
    expect(
      parsed.units.filter((unit) => isPress(unit.input) && unit.focuses),
    ).toEqual([]);
    expect(wire.filter((frame) => carriesCharacter(frame, "x"))).toEqual([]);
    expect(timesTold(world.mounted.fieldConflicts)).toBeGreaterThanOrEqual(1);
    expect(
      wire.filter(
        (frame) =>
          (frame.kind === "textRead" || frame.kind === "textEdit") &&
          frame.targetToken !== "field-1",
      ),
    ).toEqual([]);
    expectFreshPressRestoresTyping(world);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
