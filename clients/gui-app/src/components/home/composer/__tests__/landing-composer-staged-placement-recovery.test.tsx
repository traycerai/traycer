import { describe, it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

describe("desktop staged placement", () => {
  it("returns a Start-page sandbox Send to Drafts when its dropped create made no task", ({
    signal,
  }) => stagedSend("unknownAbsent", signal));

  it("drives a retired unconfirmed send after reload when its task exists", ({
    signal,
  }) => stagedSend({ reloadAfterRetirement: "exists" }, signal));

  it("returns a retired unconfirmed send after reload when its task is absent", ({
    signal,
  }) => stagedSend({ reloadAfterRetirement: "absent" }, signal));
});
