import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it } from "vitest";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import { useSavedTabsKnown } from "@/providers/use-saved-tabs-known";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import {
  clearDesktopTabsPersistence,
  observeDesktopLandingRoute,
} from "@/stores/tabs/desktop-tabs-persistence";

const NO_TABS: DesktopPerWindowSnapshot = {
  epicTabs: [],
  activeTabId: null,
  canvasByTabId: {},
  landingDrafts: [],
  activeLandingDraftId: null,
  tabStripLayout: null,
  activeRoute: null,
};

afterEach(() => {
  cleanup();
  clearDesktopTabsPersistence();
});

it("knows the account's tabs while a saved draft is still held back", () => {
  observeDesktopLandingRoute({ ...NO_TABS, landingRoutePending: true });
  const { result } = renderHook(() => useSavedTabsKnown());
  expect(result.current).toBe(false);

  act(() => {
    observeDesktopLandingRoute({
      ...NO_TABS,
      landingRoutePending: true,
      landingAdmissionId: 1,
    });
  });
  expect(result.current).toBe(true);
});

it("knows no tabs during the first load of a window without accounts", () => {
  const { result } = renderHook(() => useSavedTabsKnown(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <WindowsBridgeContext value={{ bridge: null, hasHydrated: false }}>
        {props.children}
      </WindowsBridgeContext>
    ),
  });
  expect(result.current).toBe(false);
});
