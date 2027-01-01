import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";

it("keeps checking a pending second Send when Cancel retained the create key", ({
  signal,
}) => sendWhileCreating("retainedKey", signal));

it("does not offer retry when the second Send cannot withdraw its pending record", ({
  signal,
}) => sendWhileCreating("guardedWithdrawal", signal));

it("explains a refused second Send when the credit warning has already cleared", ({
  signal,
}) => sendWhileCreating("refreshedCredit", signal));
