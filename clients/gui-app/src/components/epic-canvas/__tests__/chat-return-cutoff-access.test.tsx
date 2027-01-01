import { it } from "vitest";
import {
  installCutoff,
  checkRestoredBaseline,
} from "./chat-return-cutoff-support";

installCutoff();

it.each(["denied", "owner", "grant", "mismatch"] as const)(
  "a %s baseline retires even if immediately restored",
  checkRestoredBaseline,
);
