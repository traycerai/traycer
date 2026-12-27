import { checkSchedules } from "./screencast-typing-places-schedule-cases";
import { describe, expect, it } from "vitest";
import {
  PRESS_KINDS,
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
  checkSchedules(plainScheduleRows());
});
