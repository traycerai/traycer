import { cleanup } from "@testing-library/react";
import { afterEach, describe, it, vi } from "vitest";
import {
  expectOneOrder,
  redialScheduleRows,
  runSchedule,
  type ScheduleRow,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

const rows = redialScheduleRows().filter(({ answer }) => answer !== "honoured");

// Every order contains pressB, and pressC can only follow it.
function orders(
  answer: "declined" | "revoked",
  firstPress: "before" | "after",
) {
  return rows.filter((row) => {
    const before = row.order.indexOf("pressB") < row.order.indexOf("reconnect");
    return row.answer === answer && before === (firstPress === "before");
  });
}

export const refusedOrders = {
  declinedBefore: orders("declined", "before"),
  declinedAfter: orders("declined", "after"),
  revokedBefore: orders("revoked", "before"),
  revokedAfter: orders("revoked", "after"),
};

export function checkRefusedOrders(orders: readonly ScheduleRow[]): void {
  describe("the page receives what the person did, in the order they did it, when a reconnect is refused", () => {
    afterEach(() => {
      cleanup();
      vi.restoreAllMocks();
    });

    // Keep the full order in the title. Truncating it hides distinct endings.
    for (const { name, kind, answer, order } of orders) {
      it(name, () => {
        expectOneOrder(order, runSchedule(kind, answer, order));
      });
    }
  });
}
