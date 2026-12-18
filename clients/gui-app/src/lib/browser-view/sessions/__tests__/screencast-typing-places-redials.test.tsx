import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  expectNoTypingLostToInertContact,
  expectOneOrder,
  parseWire,
  redialScheduleRows,
  runSchedule,
  wireOf,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

describe("the page receives what the person did, in the order they did it, across an honoured reconnect", () => {
  const rows = redialScheduleRows().filter(
    ({ answer }) => answer === "honoured",
  );
  it.each(rows.filter(({ kind }) => kind.movesFocus))(
    "$name",
    ({ kind, answer, order }) => {
      expectOneOrder(order, runSchedule(kind, answer, order));
    },
  );

  it.each(rows.filter(({ kind }) => !kind.movesFocus))(
    "$name: the contact costs no typing",
    ({ kind, answer, order }) => {
      const run = runSchedule(kind, answer, order);
      expectNoTypingLostToInertContact(order, run.world);
      expect(parseWire(wireOf(run.world)).faults).toEqual([]);
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
