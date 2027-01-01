import { it } from "vitest";
import {
  installCutoff,
  checkPermanentRefusal,
} from "./chat-return-cutoff-support";

installCutoff();

it.each(["membership-removed", "not-a-member", "not-admitted"] as const)(
  "retires on a permanent %s refusal even if cleared before render",
  checkPermanentRefusal,
);
