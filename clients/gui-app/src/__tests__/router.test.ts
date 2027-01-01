import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAppRouter } from "@/router";
import {
  lastExplicitNestedFocusIntentSeq,
  resetNestedFocusNavigationIntentsForTests,
} from "@/lib/nested-focus-navigation-intent";

describe("createAppRouter", () => {
  it("boots from the desktop initial route without relying on the URL hash", () => {
    const router = createAppRouter("/epics/epic-a", null);

    expect(router.state.location.pathname).toBe("/epics/epic-a");
  });

  // Without Electron or mobile context, supplying initialRoute selects
  // memory history so back() exercises the router's real subscription.
  describe("nested-focus traversal observer wiring", () => {
    beforeEach(() => {
      resetNestedFocusNavigationIntentsForTests();
    });

    afterEach(() => {
      resetNestedFocusNavigationIntentsForTests();
    });

    it("marks a traversal landing on a nested focus target through the router's own history", () => {
      const tileHref =
        "/epics/epic-wiring/tab-wiring?focusPaneId=pane-1&focusTileInstanceId=tile-1";
      const router = createAppRouter(tileHref, null);
      router.history.push("/epics/epic-wiring/tab-wiring");
      const before = lastExplicitNestedFocusIntentSeq(
        "epic-wiring",
        "tab-wiring",
      );

      router.history.back();

      expect(
        lastExplicitNestedFocusIntentSeq("epic-wiring", "tab-wiring"),
      ).toBeGreaterThan(before);
    });
  });
});
