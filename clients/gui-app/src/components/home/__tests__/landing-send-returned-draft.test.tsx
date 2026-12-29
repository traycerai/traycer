import { describe } from "vitest";
import { checkReturnedLandingDraft } from "./landing-send-returned-draft.fixture";

describe("a remote edit while sending a home draft", () => {
  checkReturnedLandingDraft(1);
});
