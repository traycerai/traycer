/**
 * What the orders sweep of the focus window
 * (`screencast-typing-focus-window-orders-*.test.tsx`) shares across its press
 * kinds: its cases, and what every one must leave quiet.
 */
import { expect } from "vitest";
import {
  isPress,
  answerCovers,
  focusProbesOf,
  sentOperations,
  parseWire,
  subsetsOf,
  validOrders,
  type NamedEvent,
  orderRows,
  type PressKind,
  wireOf,
  type ScheduleWorld,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

const FOCUS_EVENTS: readonly NamedEvent[] = [
  "letter",
  "imeLetter",
  "pressB",
  "nontext",
  "answer",
  "sampleB",
  "heldPicture",
  "pictureBack",
];

/**
 * Orders of live presses, Tabs, typing, the page's answers and a held picture
 * (access `navigation`, then back). A held picture is always given back.
 */
function focusOrders(): NamedEvent[][] {
  const before: ReadonlyArray<readonly [NamedEvent, NamedEvent]> = [
    ["heldPicture", "pictureBack"],
    ["pressB", "sampleB"],
    ["letter", "answer"],
    ["imeLetter", "answer"],
  ];
  return [3, 4, 5]
    .flatMap((size) => subsetsOf(FOCUS_EVENTS, size))
    .filter(
      (subset) =>
        (subset.includes("pressB") || subset.includes("nontext")) &&
        subset.includes("heldPicture") === subset.includes("pictureBack") &&
        (!subset.includes("answer") ||
          subset.includes("letter") ||
          subset.includes("imeLetter")) &&
        (!subset.includes("sampleB") || subset.includes("pressB")) &&
        !(subset.includes("letter") && subset.includes("imeLetter")),
    )
    .flatMap((subset) =>
      validOrders(
        subset,
        before.filter(
          ([earlier, later]) =>
            subset.includes(earlier) && subset.includes(later),
        ),
        () => true,
      ),
    );
}

/** One case per order and press kind: its name, the kind and the order. */
export function focusWindowOrderCases(kinds: readonly PressKind[]): Array<{
  readonly name: string;
  readonly kind: PressKind;
  readonly order: readonly NamedEvent[];
}> {
  return kinds.flatMap((kind) =>
    orderRows(focusOrders()).map(({ name, order }) => ({
      name: `${kind.name} · ${name}`,
      kind,
      order,
    })),
  );
}

/**
 * Between a press that landed, or a Tab, and the page's answer to its probe,
 * nothing is an edit or a read of A other than the probe itself.
 */
export function expectProbeWindowsQuiet(world: ScheduleWorld): void {
  const wire = wireOf(world);
  const probeFrames = new Set(focusProbesOf(wire));
  const inputs = parseWire(wire).units.filter(
    (unit) =>
      (isPress(unit.input) && unit.focuses) || unit.identity === "nontext:Tab",
  );
  inputs.forEach((input, at) => {
    const nextStart = inputs.at(at + 1)?.start ?? wire.length;
    const probeAt = wire.findIndex(
      (frame, index) =>
        index > input.start && index < nextStart && probeFrames.has(frame),
    );
    // A press that landed or a Tab on a mirrored field is probed before the
    // next press or Tab begins.
    expect(probeAt).toBeGreaterThanOrEqual(0);
    const operation = sentOperations(wire).find(
      (sent) => sent.index === probeAt,
    );
    if (operation === undefined) throw new Error("a probe is a sent read");
    // An answer credits the probe only as the host would.
    const answer = world.answers.find((reply) =>
      answerCovers(world, reply, operation),
    );
    const window = wire.slice(input.end + 1, answer?.at ?? wire.length);
    expect(
      window.filter(
        (frame) =>
          frame.kind === "textEdit" ||
          (frame.kind === "textRead" && !probeFrames.has(frame)),
      ),
    ).toEqual([]);
  });
}
