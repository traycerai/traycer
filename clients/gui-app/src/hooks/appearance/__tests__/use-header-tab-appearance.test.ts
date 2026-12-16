import { createElement, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskLabel } from "@traycer/protocol/host/organization/schemas";
import {
  customTaskLabel,
  labelsView,
  organizationContextOf,
  ownTaskLabel,
  systemTaskLabel,
} from "@/__tests__/organization-label-fixtures";
import { useHeaderTabAppearance } from "@/hooks/appearance/use-header-tab-appearance";
import { OrganizationContext } from "@/hooks/organization/organization-context";
import { emptyTabStripLayout, tabRefKey } from "@/stores/tabs/layout";
import { TAB_KINDS } from "@/stores/tabs/registry";
import { useTabsStore } from "@/stores/tabs/store";
import { tabAppearance, type HeaderTab } from "@/stores/tabs/types";

/**
 * The three tiers of a tab's paint, through the real hook, the real store and
 * an organization view that carries the task's labels.
 *
 * The sample workspace is the tab that made the kind's own tier matter: its
 * amber cap is a property of the KIND (L-87), and the hook once replaced the
 * whole appearance object with what it found in `customizations`, so a kind
 * that shipped one had it erased on the way to the strip.
 */

const SAMPLE_TAB: HeaderTab = TAB_KINDS["sample-workspace"].build(null);
const TASK_ID = "task-1";
const TASK_TAB: HeaderTab = TAB_KINDS.epic.build({
  view: { tabId: "tab-1", epicId: TASK_ID, name: "Task" },
  hostId: null,
});
const TASK_KEY = tabRefKey({ kind: "epic", id: "tab-1" });

const BLUE = "#8ab4f8";
const RED = "#f28b82";
const GREEN = "#81c995";
const ORANGE = "#fcad70";

/** The colours the strip paints a tab with, in order, for `labels` on its task. */
function paintedWith(
  tab: HeaderTab,
  labels: ReadonlyArray<TaskLabel>,
): readonly string[] {
  const context = organizationContextOf(labelsView({ [TASK_ID]: labels }));
  const { result } = renderHook(() => useHeaderTabAppearance(tab), {
    wrapper: (props: { readonly children: ReactNode }) =>
      createElement(OrganizationContext, { value: context }, props.children),
  });
  const resolved = result.current;
  if (resolved === null) throw new Error("the hook dropped the tab");
  return tabAppearance(resolved)?.colors ?? [];
}

afterEach(() => {
  useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
});

describe("useHeaderTabAppearance", () => {
  it("keeps a kind's own colours when the tab's task has no label", () => {
    // Read off the kind rather than restated, so this measures whatever the
    // sample tab actually ships.
    const own = tabAppearance(SAMPLE_TAB)?.colors ?? [];
    expect(own).not.toHaveLength(0);

    expect(paintedWith(SAMPLE_TAB, [])).toEqual(own);
  });

  it("paints a task's own labels in name order, ignoring case", () => {
    expect(
      paintedWith(TASK_TAB, [
        ownTaskLabel("beta", RED),
        ownTaskLabel("Alpha", BLUE),
        ownTaskLabel("charlie", GREEN),
      ]),
    ).toEqual([BLUE, RED, GREEN]);
  });

  it("lists other people's labels after the viewer's own, by owner and then by name", () => {
    expect(
      paintedWith(TASK_TAB, [
        customTaskLabel({ ownerId: "user-zed", name: "Alpha", color: ORANGE }),
        customTaskLabel({ ownerId: "user-aaa", name: "Zulu", color: GREEN }),
        customTaskLabel({ ownerId: "user-aaa", name: "Mike", color: RED }),
        ownTaskLabel("Omega", BLUE),
      ]),
    ).toEqual([BLUE, RED, GREEN, ORANGE]);
  });

  it("adds nothing for a system label or a label with no colour", () => {
    expect(
      paintedWith(TASK_TAB, [
        systemTaskLabel("imported"),
        systemTaskLabel("automation"),
        ownTaskLabel("Plain", null),
        ownTaskLabel("Blue", BLUE),
      ]),
    ).toEqual([BLUE]);
  });

  it("lets a group's colour win alone over the task's labels", () => {
    useTabsStore.setState({
      customizations: {
        [TASK_KEY]: { groupId: "group-1", organizationOwnerId: "user-1" },
      },
      groups: {
        "group-1": {
          name: "Work",
          color: ORANGE,
          collapsed: false,
          organizationOwnerId: "user-1",
        },
      },
    });

    expect(
      paintedWith(TASK_TAB, [ownTaskLabel("A", BLUE), ownTaskLabel("B", RED)]),
    ).toEqual([ORANGE]);
  });

  it("does not draw a group the account did not write: the labels show", () => {
    // No `organizationOwnerId`: a group the retired machine-local grouping made.
    useTabsStore.setState({
      customizations: { [TASK_KEY]: { groupId: "group-1" } },
      groups: {
        "group-1": { name: "Work", color: ORANGE, collapsed: false },
      },
    });

    expect(paintedWith(TASK_TAB, [ownTaskLabel("A", BLUE)])).toEqual([BLUE]);
  });

  it("paints nothing for a kind that ships no appearance", () => {
    const history = TAB_KINDS.history.build({
      id: "history",
      kind: "history",
      name: "History",
      lastPath: null,
    });
    expect(tabAppearance(history)).toBeNull();

    expect(paintedWith(history, [ownTaskLabel("A", BLUE)])).toEqual([]);
  });
});
