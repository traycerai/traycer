import { cleanup } from "@testing-library/react";
import { afterEach, describe, it, vi } from "vitest";
import {
  expectOneOrder,
  redialScheduleRows,
  runSchedule,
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
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
