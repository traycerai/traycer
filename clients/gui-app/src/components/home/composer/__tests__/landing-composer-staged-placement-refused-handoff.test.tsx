import { describe, it } from "vitest";
import { stagedSend } from "./landing-composer-staged-placement-fixture";

describe("desktop staged placement", () => {
  it("keeps the recovered New sandbox Open and its key after reload when placement fails before taking the draft", ({
    signal,
  }) => stagedSend("refuseRecoveredOpen", signal));

  it("drops a refused Start-page handoff main kept, once reloaded, for its draft and sandbox, and sends the next press once", ({
    signal,
  }) => stagedSend("afterKeptRecord", signal));

  it("drops a refused Start-page handoff still resting for its draft when the draft is sent again, and sends once", ({
    signal,
  }) => stagedSend("restingThenSent", signal));

  it("drops a refused Start-page handoff still resting for its draft when the draft is deleted, and gives nothing back", ({
    signal,
  }) => stagedSend("restingThenDeleted", signal));
});
