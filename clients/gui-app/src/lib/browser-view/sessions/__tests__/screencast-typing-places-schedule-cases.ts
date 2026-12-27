import { cleanup } from "@testing-library/react";
import { afterEach, it, vi } from "vitest";
import {
  expectNoTypingLostToInertContact,
  expectOneOrder,
  runSchedule,
  type ScheduleRow,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

export function checkSchedules(rows: readonly ScheduleRow[]): void {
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
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
