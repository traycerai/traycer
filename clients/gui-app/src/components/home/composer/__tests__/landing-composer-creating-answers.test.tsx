import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";

it("retires the earlier task's Retry when the new Send is still checking delivery", ({
  signal,
}) => sendWhileCreating("previousFailure", signal));

it("keeps a third Send's host refusal when the earlier balance read ends", ({
  signal,
}) => sendWhileCreating("thirdHost", signal));

it("shows Checking and blocks another Send after the composer remounts", ({
  signal,
}) => sendWhileCreating("remount", signal));
