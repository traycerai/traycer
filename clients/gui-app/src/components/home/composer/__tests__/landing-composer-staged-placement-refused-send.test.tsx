import { describe, it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

describe("desktop staged placement, a Start-page Send the host refused", () => {
  it("returns the message to Drafts once", ({ signal }) =>
    stagedSend("refused", signal));

  it("returns the message when its sent draft can't be retired", ({ signal }) =>
    stagedSend("refusedUnretired", signal));
});
