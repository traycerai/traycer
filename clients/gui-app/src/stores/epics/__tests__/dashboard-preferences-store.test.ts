import { beforeEach, expect, it } from "vitest";
import { useDashboardPreferencesStore } from "../dashboard-preferences-store";

beforeEach(() => {
  useDashboardPreferencesStore.setState({ dismissedNotices: {} });
});

it.each(["constructor", "__proto__"])(
  "remembers a dismissed notice for a person whose id is %s",
  (viewerId) => {
    const { dismissNotice } = useDashboardPreferencesStore.getState();
    dismissNotice(viewerId, "set-1");
    dismissNotice(viewerId, "set-2");

    const { dismissedNotices } = useDashboardPreferencesStore.getState();
    expect(Object.entries(dismissedNotices)).toEqual([
      [viewerId, ["set-1", "set-2"]],
    ]);
  },
);
