import "../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  enterBuyingCase,
  FakeAppStorefront,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { CreditRemedy } from "@/components/buying/credit-remedy";
import {
  useBuyingOffer,
  useOpenBillingPage,
  useOpenPlanPage,
} from "@/hooks/buying/use-buying-offer";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";
import { RunnerHostContext } from "@/providers/runner-host-context";

const BILLING_URL = "https://example.test/billing";

const opened = vi.hoisted<string[]>(() => []);
const seam = vi.hoisted(() => ({ fails: false }));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => (url: string) => {
    opened.push(url);
    return seam.fails
      ? Promise.reject(new Error("no browser"))
      : Promise.resolve();
  },
}));

function within(runnerHost: IRunnerHost) {
  return function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <RunnerHostContext value={runnerHost}>{props.children}</RunnerHostContext>
    );
  };
}

function inIphoneStore(country: string | null): FakeAppStorefront {
  setMobileApp(true);
  setMobileAppPlatform("ios");
  return new FakeAppStorefront(country);
}

beforeEach(() => {
  opened.length = 0;
  seam.fails = false;
});

afterEach(() => {
  cleanup();
  leaveBuyingCase();
});

describe.each(BUYING_CASES)("$name", (buyingCase) => {
  it("draws the button, the words or nothing", () => {
    const appStorefront = enterBuyingCase(buyingCase);
    const view = render(
      <CreditRemedy>
        <button type="button">Add credits</button>
      </CreditRemedy>,
      { wrapper: within(createFakeRunnerHost({ appStorefront })) },
    );

    expect(view.queryByRole("button") !== null).toBe(
      buyingCase.offer === "link",
    );
    expect(view.container.textContent).toBe(
      {
        link: "Add credits",
        words: "You can add credit on our website.",
        nothing: "",
      }[buyingCase.offer],
    );
  });

  it("opens the billing page only where there is a link", () => {
    const appStorefront = enterBuyingCase(buyingCase);
    const { result } = renderHook(() => useOpenBillingPage(), {
      wrapper: within(createFakeRunnerHost({ appStorefront })),
    });

    result.current(BILLING_URL, null);

    expect(opened).toEqual(buyingCase.offer === "link" ? [BILLING_URL] : []);
  });

  it("opens a plan's page only outside an installed app, and says whether it did", async () => {
    enterBuyingCase(buyingCase);
    const { result } = renderHook(() => useOpenPlanPage());
    const showsPlans = buyingCase.platform === null;

    await expect(result.current(BILLING_URL, null)).resolves.toBe(showsPlans);

    expect(opened).toEqual(showsPlans ? [BILLING_URL] : []);
  });
});

describe("a plan's page that cannot be opened", () => {
  it("is answered as not opened", async () => {
    seam.fails = true;
    const { result } = renderHook(() => useOpenPlanPage());

    await expect(result.current(BILLING_URL, null)).resolves.toBe(false);

    expect(opened).toEqual([BILLING_URL]);
  });
});

describe("a change of store while the app is open", () => {
  it("is followed by what is on the screen, until it is gone", () => {
    const appStorefront = inIphoneStore(null);
    const view = renderHook(() => useBuyingOffer(), {
      wrapper: within(createFakeRunnerHost({ appStorefront })),
    });
    expect(view.result.current).toBe("nothing");

    act(() => appStorefront.change("USA"));
    expect(view.result.current).toBe("link");
    act(() => appStorefront.change("DEU"));
    expect(view.result.current).toBe("nothing");

    view.unmount();
    expect(appStorefront.followers()).toBe(0);
  });

  it("is asked again at the press, by an opener made in the US store", () => {
    const appStorefront = inIphoneStore("USA");
    const { result } = renderHook(() => useOpenBillingPage(), {
      wrapper: within(createFakeRunnerHost({ appStorefront })),
    });
    const drawnInTheUs = result.current;

    appStorefront.change("DEU");
    drawnInTheUs(BILLING_URL, null);

    expect(opened).toEqual([]);
  });
});

describe("without a runner host", () => {
  it("says nothing about buying on an iPhone", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");

    const { result } = renderHook(() => useBuyingOffer());

    expect(result.current).toBe("nothing");
  });
});
