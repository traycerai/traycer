import { it } from "vitest";
import {
  installCutoff,
  checkPermanentRefusal,
} from "./chat-return-cutoff-support";

installCutoff();

it.each([
  "host-claimed",
  "nobody-signed-in",
  "older-host",
  "unrecognised-refusal",
] as const)(
  "retires on a permanent %s refusal even if cleared before render",
  checkPermanentRefusal,
);
