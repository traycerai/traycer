/**
 * The places a person can be when a screen offers to sell them credit.
 * `offer` is what that screen may show there.
 *
 * `enterBuyingCase` in a test, hand the returned storefront to the runner host
 * as `appStorefront`, and `leaveBuyingCase` in `afterEach`.
 */
import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type { BuyingOffer } from "@/lib/buying/buying-offer";
import { installRunnerHostSnapshot } from "@/lib/host/runner-host-snapshot";
import {
  setMobileApp,
  setMobileAppPlatform,
  setWebApp,
  type MobileAppPlatform,
} from "@/lib/mobile-app";

export class FakeAppStorefront implements IAppStorefrontHost {
  private readonly handlers = new Set<() => void>();

  constructor(private current: string | null) {}

  country(): string | null {
    return this.current;
  }

  subscribe(handler: () => void): Disposable {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  /** The person's account moves to another store. */
  change(country: string | null): void {
    this.current = country;
    for (const handler of [...this.handlers]) handler();
  }

  followers(): number {
    return this.handlers.size;
  }
}

export interface BuyingCase {
  readonly name: string;
  readonly offer: BuyingOffer;
  /** `null` is the desktop app and the website. */
  readonly platform: MobileAppPlatform | null;
  readonly website: boolean;
  readonly country: string | null;
}

export const BUYING_CASES: ReadonlyArray<BuyingCase> = [
  {
    name: "desktop",
    offer: "link",
    platform: null,
    website: false,
    country: null,
  },
  {
    name: "the website",
    offer: "link",
    platform: null,
    website: true,
    country: null,
  },
  {
    name: "iPhone, US store",
    offer: "link",
    platform: "ios",
    website: false,
    country: "USA",
  },
  {
    name: "iPhone, another store",
    offer: "nothing",
    platform: "ios",
    website: false,
    country: "DEU",
  },
  {
    name: "iPhone, store unknown",
    offer: "nothing",
    platform: "ios",
    website: false,
    country: null,
  },
  {
    name: "Android",
    offer: "words",
    platform: "android",
    website: false,
    country: null,
  },
];

/** The storefront is the iPhone app's alone: `null` everywhere else. */
export function enterBuyingCase(
  buyingCase: BuyingCase,
): FakeAppStorefront | null {
  setMobileApp(buyingCase.platform !== null);
  setMobileAppPlatform(buyingCase.platform);
  setWebApp(buyingCase.website);
  return buyingCase.platform === "ios"
    ? new FakeAppStorefront(buyingCase.country)
    : null;
}

export function leaveBuyingCase(): void {
  setMobileApp(false);
  setMobileAppPlatform(null);
  setWebApp(false);
  installRunnerHostSnapshot(null);
}

/** What a screen must not say where nothing about buying may be said. */
export const SAYS_OF_BUYING =
  /add credit|top up|buy|purchase|upgrade|plan|dashboard|website|\$/i;
