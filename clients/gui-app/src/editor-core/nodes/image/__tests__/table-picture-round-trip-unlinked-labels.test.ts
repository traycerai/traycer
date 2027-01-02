import {
  plain,
  titled,
  plainBaseline,
  titledBaseline,
  checkShortLabels,
} from "./table-picture-round-trip-support";
import { it } from "vitest";

it.each([
  ["plain", plain, plainBaseline],
  ["titled", titled, titledBaseline],
] as const)("round-trips all 9,330 short %s labels", (_, shape, baseline) => {
  checkShortLabels(shape, baseline);
});
