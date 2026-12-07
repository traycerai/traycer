import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useStartPageShown } from "@/hooks/host/use-start-page-shown";
import { createAppRouter } from "@/router";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useTabsStore } from "@/stores/tabs/store";
import { resetTabsStoreForTest } from "@/stores/tabs/test-support/tabs-store-fixtures";

function shownAt(route: string): boolean {
  const router = createAppRouter(route, null);
  return renderHook(() => useStartPageShown(router)).result.current;
}

function focusTab(ref: {
  readonly kind: "draft" | "epic";
  readonly id: string;
}) {
  const tabs = useTabsStore.getState();
  tabs.ensurePresent(ref);
  tabs.focusRef(ref);
}

describe("useStartPageShown", () => {
  beforeEach(() => {
    resetTabsStoreForTest();
    useOnboardingStore.getState().complete();
  });

  afterEach(() => {
    cleanup();
    useOnboardingStore.getState().reset();
    resetTabsStoreForTest();
  });

  it("is true when the route and the active strip tab name the same draft", () => {
    focusTab({ kind: "draft", id: "draft-1" });

    expect(shownAt("/draft/draft-1")).toBe(true);
  });

  it("is false until the window's tabs have hydrated, and true once they have", () => {
    focusTab({ kind: "draft", id: "draft-1" });
    const router = createAppRouter("/draft/draft-1", null);
    let hasHydrated = false;
    function Wrapper(props: { readonly children: ReactNode }): ReactNode {
      return (
        <WindowsBridgeContext.Provider value={{ bridge: null, hasHydrated }}>
          {props.children}
        </WindowsBridgeContext.Provider>
      );
    }
    const view = renderHook(() => useStartPageShown(router), {
      wrapper: Wrapper,
    });
    expect(view.result.current).toBe(false);

    hasHydrated = true;
    view.rerender();

    expect(view.result.current).toBe(true);
  });

  it("is false on a bare root, which names no surface yet", () => {
    focusTab({ kind: "draft", id: "draft-1" });

    expect(shownAt("/")).toBe(false);
  });

  it("is false on a draft route while the active strip tab is a restored task", () => {
    focusTab({ kind: "epic", id: "epic-1" });

    expect(shownAt("/draft/draft-1")).toBe(false);
  });

  it("is false when the active strip draft is another draft than the route's", () => {
    focusTab({ kind: "draft", id: "draft-2" });

    expect(shownAt("/draft/draft-1")).toBe(false);
  });

  it("is false on an epic and on Settings routes", () => {
    focusTab({ kind: "draft", id: "draft-1" });

    expect(shownAt("/epics/epic-1")).toBe(false);
    expect(shownAt("/settings/general")).toBe(false);
  });

  it("is false while onboarding is not completed", () => {
    focusTab({ kind: "draft", id: "draft-1" });
    useOnboardingStore.getState().reset();

    expect(shownAt("/draft/draft-1")).toBe(false);
  });
});
