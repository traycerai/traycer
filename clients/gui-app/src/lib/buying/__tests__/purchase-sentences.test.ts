import { describe, expect, it } from "vitest";
import { withinOffer } from "@/lib/buying/purchase-sentences";

const CAUSE = "You're out of credits.";
const ON_WEBSITE = "You can add credit on our website.";

const TO_THE_BUYER = [
  "Purchase a credit bundle or upgrade to a credit-based plan to continue.",
  "Please purchase credits or upgrade your plan to continue using Traycer.",
];

const TO_A_MEMBER = [
  "Ask an organization admin to purchase more credits.",
  "Please purchase more credits to continue using the service.",
  "If the team is also out of credit, they'll need to buy more.",
];

describe.each(TO_THE_BUYER)("the sentence to a buyer: %s", (sentence) => {
  it("stays where there is a link", () => {
    expect(withinOffer(`${CAUSE} ${sentence}`, "link")).toBe(
      `${CAUSE} ${sentence}`,
    );
  });

  it("becomes the website words, alone and after another sentence", () => {
    expect(withinOffer(sentence, "words")).toBe(ON_WEBSITE);
    expect(withinOffer(`${CAUSE} ${sentence}`, "words")).toBe(
      `${CAUSE} ${ON_WEBSITE}`,
    );
  });

  it("is dropped where nothing is said, alone and after another sentence", () => {
    expect(withinOffer(sentence, "nothing")).toBe("");
    expect(withinOffer(`${CAUSE} ${sentence}`, "nothing")).toBe(CAUSE);
  });
});

describe.each(TO_A_MEMBER)("the sentence to a member: %s", (sentence) => {
  it("stays where there is a link", () => {
    expect(withinOffer(`${CAUSE} ${sentence}`, "link")).toBe(
      `${CAUSE} ${sentence}`,
    );
  });

  it.each(["words" as const, "nothing" as const])(
    "is dropped for %s, and nothing stands in for it",
    (offer) => {
      expect(withinOffer(sentence, offer)).toBe("");
      expect(withinOffer(`${CAUSE} ${sentence}`, offer)).toBe(CAUSE);
    },
  );
});

describe("another company's message", () => {
  it.each(["link" as const, "words" as const, "nothing" as const])(
    "is left as it is for %s",
    (offer) => {
      const text =
        "Your credit balance is too low. Please add credits or upgrade your plan.";

      expect(withinOffer(text, offer)).toBe(text);
    },
  );
});
