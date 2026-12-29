import { expect, it } from "vitest";
import { redialScheduleRows } from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";
import {
  checkRefusedOrders,
  refusedOrders,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-redials-refused";

checkRefusedOrders(refusedOrders.declinedBefore);

it("covers every refused reconnect order exactly once across the four files", () => {
  const expected = redialScheduleRows()
    .filter(({ answer }) => answer !== "honoured")
    .map(({ name }) => name);
  const actual = Object.values(refusedOrders)
    .flat()
    .map(({ name }) => name);
  expect(actual).toHaveLength(1428);
  expect(new Set(actual).size).toBe(actual.length);
  expect(actual.sort()).toEqual(expected.sort());
});
