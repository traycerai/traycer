import { afterEach, describe, expect, it } from "vitest";
import {
  BUYING_CASES,
  enterBuyingCase,
  FakeAppStorefront,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  buyingOfferOf,
  creditLine,
  currentBuyingOffer,
  showsPlans,
  shownShortfallMc,
} from "@/lib/buying/buying-offer";
import { installRunnerHostSnapshot } from "@/lib/host/runner-host-snapshot";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";

const CAUSE = "Out of credits.";
const REMEDY = "Add credits to wake it.";

afterEach(leaveBuyingCase);

describe.each(BUYING_CASES)("$name", (buyingCase) => {
  it("may show what the case allows", () => {
    const appStorefront = enterBuyingCase(buyingCase);

    expect(buyingOfferOf({ appStorefront })).toBe(buyingCase.offer);
    installRunnerHostSnapshot(createFakeRunnerHost({ appStorefront }));
    expect(currentBuyingOffer()).toBe(buyingCase.offer);
  });

  it("shows plans outside the installed app alone", () => {
    enterBuyingCase(buyingCase);

    expect(showsPlans()).toBe(buyingCase.platform === null);
  });
});

describe("where no storefront can be read", () => {
  it.each([
    { platform: "ios" as const, offer: "nothing" },
    { platform: "android" as const, offer: "words" },
    { platform: null, offer: "link" },
  ])(
    "answers $offer for platform $platform without a runner host or a native part",
    ({ platform, offer }) => {
      setMobileApp(platform !== null);
      setMobileAppPlatform(platform);

      expect(buyingOfferOf(null)).toBe(offer);
      expect(buyingOfferOf({ appStorefront: null })).toBe(offer);
      expect(currentBuyingOffer()).toBe(offer);
    },
  );
});

describe("currentBuyingOffer", () => {
  it("asks the store again each time", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const appStorefront = new FakeAppStorefront("USA");
    installRunnerHostSnapshot(createFakeRunnerHost({ appStorefront }));
    expect(currentBuyingOffer()).toBe("link");

    appStorefront.change("DEU");

    expect(currentBuyingOffer()).toBe("nothing");
  });
});

describe("creditLine", () => {
  it.each([
    { offer: "link" as const, remedy: REMEDY, said: `${CAUSE} ${REMEDY}` },
    { offer: "link" as const, remedy: null, said: CAUSE },
    {
      offer: "words" as const,
      remedy: REMEDY,
      said: "Out of credits. You can add credit on our website.",
    },
    {
      offer: "words" as const,
      remedy: null,
      said: "Out of credits. You can add credit on our website.",
    },
    { offer: "nothing" as const, remedy: REMEDY, said: CAUSE },
    { offer: "nothing" as const, remedy: null, said: CAUSE },
  ])("says '$said' for $offer", ({ offer, remedy, said }) => {
    expect(creditLine(CAUSE, remedy, offer)).toBe(said);
  });
});

describe("shownShortfallMc", () => {
  it.each([
    { offer: "link" as const, shown: 1500 },
    { offer: "words" as const, shown: 1500 },
    { offer: "nothing" as const, shown: null },
  ])("gives $shown for $offer", ({ offer, shown }) => {
    expect(shownShortfallMc(1500, offer)).toBe(shown);
  });
});
