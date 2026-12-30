import { describe, it } from "vitest";
import { checkSiblingDelivery } from "./landing-draft-sibling-delivery.fixture";
import { setupLandingComposerActions } from "./use-landing-composer-actions.fixture";

describe("delivery to a second open window", () => {
  setupLandingComposerActions();
  it.for([
    "saved",
    "sent copy",
    "unavailable",
    "late ack",
    "divergence",
    "lost write",
    "lost answer",
  ])(
    "preserves the exact unsent draft through restart (%s)",
    checkSiblingDelivery,
  );
});
