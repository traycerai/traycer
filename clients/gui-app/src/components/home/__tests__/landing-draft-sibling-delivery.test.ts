import { describe, it } from "vitest";
import { checkSiblingDelivery } from "./landing-draft-sibling-delivery.fixture";
import { setupLandingComposerActions } from "./use-landing-composer-actions.fixture";

describe("delivery to a second open window", () => {
  setupLandingComposerActions();
  it.for([
    "editor only",
    "delayed paste",
    "duplicate",
    "composing",
    "host delete",
    "image",
    "host image",
    "older",
    "same",
  ])(
    "preserves the exact unsent draft through restart (%s)",
    checkSiblingDelivery,
  );
});
