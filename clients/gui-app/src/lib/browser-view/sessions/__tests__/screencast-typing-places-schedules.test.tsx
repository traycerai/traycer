import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PRESS_KINDS,
  expectNoTypingLostToInertContact,
  expectOneOrder,
  accessScheduleRows,
  plainScheduleRows,
  parseWire,
  runSchedule,
  timesTold,
  type NamedEvent,
  type ScheduleWorld,
  wireOf,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

describe("a Backspace made after a reconnect, before B, with no letter typed", () => {
  const ORDER: readonly NamedEvent[] = [
    "reconnect",
    "backspace",
    "pressB",
    "grant",
  ];
  const [translated] = PRESS_KINDS;
  const unitsOf = (world: ScheduleWorld): string[] => {
    const parsed = parseWire(wireOf(world));
    expect(parsed.faults).toEqual([]);
    return parsed.units.map((unit) => unit.identity);
  };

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
  const rows = [...plainScheduleRows(), ...accessScheduleRows()];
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
