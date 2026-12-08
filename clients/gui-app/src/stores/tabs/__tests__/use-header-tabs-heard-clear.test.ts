/**
 * A draft tab in a desktop window that hears another window's Clear local app
 * state. Owner ruling: every other open window switches to the cleared state
 * at once, the same as the window that acted. That window reloads with no
 * landing draft, so no draft tab is restored; this window drops its draft
 * tab at once, and `TopLevelTabHost` mounts no surface (no composer) for it.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openDesktopPreferences } from "@/lib/persist/preference-storage";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useHeaderTabs } from "@/stores/tabs/use-header-tabs";

let main: DesktopStateTestMain | null = null;

function resetStores(): void {
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
}

beforeEach(resetStores);

afterEach(async () => {
  cleanup();
  resetStores();
  await main?.close();
  main = null;
});

it("drops a draft tab when its window hears another window's Clear", async () => {
  const clearing = await DesktopStateTestMain.create();
  main = clearing;
  await openDesktopPreferences(clearing.bridge);
  useLandingDraftStore.getState().createDraftWithId("draft-a", null);
  useTabsStore.setState({
    stripOrder: [{ kind: "draft", id: "draft-a" }],
    items: [
      {
        kind: "tab",
        id: "item-draft-a",
        ref: { kind: "draft", id: "draft-a" },
      },
    ],
    activeItemId: "item-draft-a",
  });
  const tabs = renderHook(() => useHeaderTabs());
  expect(tabs.result.current.map((tab) => [tab.kind, tab.id])).toEqual([
    ["draft", "draft-a"],
  ]);

  await act(async () => {
    await clearing.service.clear({ requestId: "clear" });
  });

  expect(tabs.result.current).toEqual([]);
});
