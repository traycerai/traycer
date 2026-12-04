/**
 * The epic ids the strip reads keep their identity until they or their order
 * change. The tab strip controller hands them to the task pin readings and
 * their menu retry, and through those to every row's handlers, so a tab list
 * rebuilt by another tab's change must hand back the ids it already gave.
 *
 * The indicator query is the host boundary, faked so the hook runs.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HeaderTab } from "@/stores/tabs/types";
import { useHeaderTabIndicators } from "../header-tab-presentation";
import {
  draftTab,
  epicTab,
} from "../side-strip/__tests__/strip-sections-fixture";

vi.mock("@/hooks/notifications/use-notification-indicators-query", () => ({
  useNotificationIndicators: () => ({ epics: {}, chats: {} }),
}));

afterEach(() => {
  cleanup();
});

const EPICS = [epicTab("epic-1"), epicTab("epic-2")];

function renderIndicators(initialTabs: ReadonlyArray<HeaderTab>) {
  return renderHook(
    (tabs: ReadonlyArray<HeaderTab>) => useHeaderTabIndicators(tabs),
    { initialProps: initialTabs },
  );
}

describe("useHeaderTabIndicators across a rebuilt tab list", () => {
  it("hands back the same epic ids when only a draft tab changed", () => {
    const view = renderIndicators([...EPICS, draftTab("Untitled")]);
    const first = view.result.current.epicIds;
    view.rerender([...EPICS, draftTab("Fix the build")]);

    expect(view.result.current.epicIds).toBe(first);
  });

  it("hands back the new epic ids when an epic tab opens", () => {
    const view = renderIndicators([...EPICS]);
    view.rerender([...EPICS, epicTab("epic-3")]);

    expect(view.result.current.epicIds).toEqual(["epic-1", "epic-2", "epic-3"]);
  });
});
