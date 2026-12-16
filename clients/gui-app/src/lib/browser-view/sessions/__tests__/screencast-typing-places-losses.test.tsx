import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INERT_CONTACTS,
  type InertMixEvent,
  carriesCharacter,
  expectFreshPressRestoresTyping,
  expectNoTypingLostToInertContact,
  expectOneOrder,
  inertMixOrders,
  isPress,
  lossScheduleRows,
  orderRows,
  parseWire,
  runInertMix,
  runSchedule,
  timesTold,
  type WorldStep,
  wireOf,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

describe("the page receives what the person did, in the order they did it, after a press is held and lost", () => {
  const rows = lossScheduleRows();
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
    expect(
      reached.filter((identity) => identity.startsWith("letter:")),
    ).toEqual(["letter:k", "letter:m"]);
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
