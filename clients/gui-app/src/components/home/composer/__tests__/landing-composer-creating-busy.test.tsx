import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";

it("keeps the edited draft and answers when a third Send finds the same stage busy", ({
  signal,
}) => sendWhileCreating("thirdBusy", signal));

it("retires the previous task’s Retry for a single Send edited during the balance check", ({
  signal,
}) => sendWhileCreating("firstWithFailure", signal));
