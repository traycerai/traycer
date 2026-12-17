import { describe, it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

describe("desktop staged placement", () => {
  it("hands a Start-page Send to a new sandbox to one pending row and one create", ({
    signal,
  }) => stagedSend("accepted", signal));

  it("returns a Start-page sandbox Send the host refused to Drafts", ({
    signal,
  }) => stagedSend("refused", signal));

  it("gives a refused Start-page sandbox handoff's stage back, says so, and sends the next press once", ({
    signal,
  }) => stagedSend("afterRefusedHand", signal));

  it("shows one inline message and no toast when the desktop guarded save is fenced", ({
    signal,
  }) => stagedSend("guardedSaveFailure", signal));

  it("sends a second press that waited out a superseded first press's staged attempt, once", ({
    signal,
  }) => stagedSend("afterSupersededPress", signal));
});
