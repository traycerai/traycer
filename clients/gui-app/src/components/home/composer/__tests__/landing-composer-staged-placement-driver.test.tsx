import { describe, it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

describe("desktop staged placement", () => {
  it("creates the sandbox of an accepted Start-page Send once the app's driver takes it up", ({
    signal,
  }) => stagedSend("acceptedThenDriven", signal));

  it("returns a driven Start-page sandbox Send to Drafts when the person cancels it while its create is out", ({
    signal,
  }) => stagedSend("acceptedThenCancelled", signal));

  it("says nothing when the person cancels a Start-page sandbox Send while its task's create is out", ({
    signal,
  }) => stagedSend("cancelledWhileCreating", signal));
});
