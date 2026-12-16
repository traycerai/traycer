import { cleanup } from "@testing-library/react";
import { afterEach, describe, it, vi } from "vitest";
import {
  expectNoTypingLostToInertContact,
  expectOneOrder,
  redialScheduleRows,
  runSchedule,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

describe("the page receives what the person did, in the order they did it, across a reconnect", () => {
  const rows = redialScheduleRows();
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
