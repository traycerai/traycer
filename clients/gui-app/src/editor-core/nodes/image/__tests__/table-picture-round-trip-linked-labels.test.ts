import {
  linked,
  both,
  linkedBaseline,
  checkShortLabels,
} from "./table-picture-round-trip-support";
import { it } from "vitest";

it.each([
  ["linked", linked, linkedBaseline],
  ["linked and titled", both, linkedBaseline],
] as const)("round-trips all 9,330 short %s labels", (_, shape, baseline) => {
  checkShortLabels(shape, baseline);
});
