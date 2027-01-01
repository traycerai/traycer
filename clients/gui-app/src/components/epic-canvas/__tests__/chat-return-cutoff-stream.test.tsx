import { it } from "vitest";
import {
  installCutoff,
  checkRestoredBaseline,
} from "./chat-return-cutoff-support";

installCutoff();

it.each(["closed", "stale", "epoch"] as const)(
  "a %s baseline retires even if immediately restored",
  checkRestoredBaseline,
);
