import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RevertButton } from "@/components/ui/revert-button";
import { LayoutFormHostContext } from "@/components/layout-editor/inspector/layout-form-host";
import {
  ReadingWidthRow,
  ResourceReadingsRow,
  SidebarSideRow,
  SidebarStartCollapsedRow,
  SurfaceAreaRows,
  TabOverflowRow,
  TabStripPositionRow,
} from "@/components/layout-editor/inspector/rows/surface-placement-rows";
import { useLayoutFormContext } from "@/components/layout-editor/inspector/use-layout-form-context";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import {
  LIVE,
  type ShownRowAvailability,
} from "@/components/layout-editor/regions/row-availability";
import { publishSettingsSurface } from "@/components/settings/__tests__/settings-surface-fixture";
import { setMobileApp } from "@/lib/mobile-app";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

/**
 * The Task tabs surface's Placement, Tab overflow and Side tab view rows, and
 * the Sidebar surface's Side and Resource readings rows. Each
 * arrangement-backed row writes the stored arrangement, a write inside a
 * session is one undo step that Discard puts back, and the revert shows only
 * while the value differs from the shipped one. Resource readings writes a
 * region value instead of the arrangement, through the same
 * `region-control-io` seam every other region control uses.
 *
 * Every row takes what the registry says about it (`availability`, `depth`),
 * which is `SurfaceAreaRows`' to place (`regions/area-rows.ts`, P1). A test
 * about a control's own write hands the row a plain live answer; a test about
 * WHEN a row is disabled or absent goes through `AreaRows`, which draws the
 * area's rows by the one form context exactly as the form does.
 */

/** A row the registry leaves plain: what a write test needs and nothing more. */
const LIVE_ROW: {
  readonly availability: ShownRowAvailability;
  readonly depth: 0 | 1;
} = { availability: LIVE, depth: 0 };

/** One area's own rows on one side of its lists, drawn as the form draws them. */
function AreaRows(props: {
  readonly surface: SurfaceGroupId;
  readonly place: "leading" | "trailing";
}): ReactNode {
  const context = useLayoutFormContext();
  return (
    <SurfaceAreaRows
      surface={props.surface}
      place={props.place}
      context={context}
    />
  );
}

/** The Readings row over the live form context its switch is read from. */
function ResourceReadings(): ReactNode {
  const context = useLayoutFormContext();
  return <ResourceReadingsRow {...LIVE_ROW} context={context} />;
}

/** The row's control group - the fieldset the registry's answer disables. */
function controlGroupOf(label: string): HTMLFieldSetElement {
  const row = screen.getByText(label).closest("[data-layout-form-row]");
  const group = row?.querySelector("fieldset");
  if (!(group instanceof HTMLFieldSetElement)) {
    throw new Error(`${label} has no control group`);
  }
  return group;
}

function historyDepth(): number {
  return useLayoutEditorStore.getState().history.past.length;
}

function pick(group: string, label: string): void {
  const radiogroup = screen.getByRole("radiogroup", { name: group });
  const option = Array.from(
    radiogroup.querySelectorAll<HTMLElement>("[role='radio']"),
  ).find((node) => node.textContent === label);
  if (option === undefined) throw new Error(`no option ${label} in ${group}`);
  fireEvent.click(option);
}

function beginSession(): void {
  useLayoutEditorStore.getState().beginSession({
    entry: "keyboard",
    source: "direct_ui",
    startedAt: 0,
    origin: { kind: "tab" },
  });
}

beforeEach(() => {
  window.localStorage.clear();
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
  });
  useLayoutEditorStore.getState().endSession();
});

afterEach(() => {
  cleanup();
  setMobileApp(false);
  setSystemTabModalApi(null);
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
  useLayoutEditorStore.getState().setFilter("");
  useLayoutEditorStore.getState().endSession();
});

describe("<TabStripPositionRow />", () => {
  it("draws Top / Left / Right over the stored placement", () => {
    render(<TabStripPositionRow {...LIVE_ROW} />);

    const options = Array.from(
      screen
        .getByRole("radiogroup", { name: "Tab placement" })
        .querySelectorAll("[role='radio']"),
    );
    expect(options.map((node) => node.textContent)).toEqual([
      "Top",
      "Left",
      "Right",
    ]);
    expect(options.map((node) => node.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    expect(screen.getByText("Placement")).toBeTruthy();
  });

  it("writes the store at rest, with no history", () => {
    render(<TabStripPositionRow {...LIVE_ROW} />);

    pick("Tab placement", "Top");

    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe("top");
    expect(historyDepth()).toBe(0);
  });

  it("is one undo step in a session, and Discard puts it back", () => {
    beginSession();
    render(<TabStripPositionRow {...LIVE_ROW} />);

    pick("Tab placement", "Right");
    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
      "right",
    );
    expect(historyDepth()).toBe(1);

    useLayoutEditorStore.getState().undo();
    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
      "left",
    );

    useLayoutEditorStore.getState().redo();
    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
      "right",
    );

    useLayoutEditorStore.getState().discard();
    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
      "left",
    );
  });

  it("offers a revert only while the placement differs from the shipped one", () => {
    render(<TabStripPositionRow {...LIVE_ROW} />);
    expect(
      screen.queryByRole("button", {
        name: "Reset tab placement to default: Left",
      }),
    ).toBeNull();

    pick("Tab placement", "Top");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset tab placement to default: Left",
      }),
    );

    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
      "left",
    );
    expect(
      screen.queryByRole("button", {
        name: "Reset tab placement to default: Left",
      }),
    ).toBeNull();
  });

  it("draws Placement, Tab overflow one level under it, then Side tab view, and nothing else", () => {
    render(<AreaRows surface="topBar" place="leading" />);

    const rows = ["Placement", "Tab overflow", "Side tab view"].map((label) => {
      const row = screen.getByText(label).closest("[data-layout-form-row]");
      if (row === null) throw new Error(`${label} is not a form row`);
      return row;
    });
    expect(rows.map((row) => row.getAttribute("data-row-depth"))).toEqual([
      "0",
      "1",
      "0",
    ]);
    // Nothing else is drawn, and in this order.
    const drawn = [...document.querySelectorAll("[data-layout-form-row]")];
    expect(drawn).toHaveLength(rows.length);
    rows.forEach((row, index) => {
      expect(drawn[index]).toBe(row);
    });
  });
});

describe("the Side tab view row", () => {
  const AT_TOP = "Set Placement to Left or Right to use this.";
  const REVERT = { name: "Reset side tab view to default: Tabs only" };

  it("is disabled with a reason while the tabs sit at the top", () => {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        tabStripPlacement: "top",
      },
    });
    render(<AreaRows surface="topBar" place="leading" />);

    const reason = screen.getByText(AT_TOP);
    expect(reason.getAttribute("data-row-availability")).toBe("disabled");
    const group = controlGroupOf("Side tab view");
    expect(group.disabled).toBe(true);
    expect(group.getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("draws the sample task's meter only in the picture without its bots", () => {
    render(<AreaRows surface="topBar" place="leading" />);
    const meterIn = (name: string): HTMLElement | null => {
      const card = screen.getByRole("radio", { name }).parentElement;
      if (card === null) throw new Error(`no card for ${name}`);
      return within(card).queryByTestId("side-tab-meter");
    };

    expect(meterIn("Tabs only")).not.toBeNull();
    expect(meterIn("Tabs, bots and threads")).toBeNull();
  });

  it("is live at a side, writes the picked view and reverts to tabs only", () => {
    render(<AreaRows surface="topBar" place="leading" />);
    expect(screen.queryByText(AT_TOP)).toBeNull();
    expect(controlGroupOf("Side tab view").disabled).toBe(false);
    expect(screen.queryByRole("button", REVERT)).toBeNull();

    fireEvent.click(
      screen.getByRole("radio", { name: "Tabs, bots and threads" }),
    );
    expect(useLayoutStore.getState().arrangement.sideTabView).toBe("bots");

    fireEvent.click(screen.getByRole("button", REVERT));
    expect(useLayoutStore.getState().arrangement.sideTabView).toBe("tabs");
  });
});

describe("<SidebarStartCollapsedRow />", () => {
  const SWITCH = { name: "Collapsed in new tasks" };
  const REVERT = {
    name: "Reset sidebar collapsed in new tasks to default: Off",
  };

  it("writes the store at rest, and offers a revert only while on", () => {
    render(<SidebarStartCollapsedRow {...LIVE_ROW} />);
    expect(
      screen.getByRole("switch", SWITCH).getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.queryByRole("button", REVERT)).toBeNull();

    fireEvent.click(screen.getByRole("switch", SWITCH));

    expect(useLayoutStore.getState().arrangement.sidebarStartCollapsed).toBe(
      true,
    );
    expect(historyDepth()).toBe(0);

    fireEvent.click(screen.getByRole("button", REVERT));
    expect(useLayoutStore.getState().arrangement.sidebarStartCollapsed).toBe(
      false,
    );
    expect(screen.queryByRole("button", REVERT)).toBeNull();
  });

  it("is one undo step in a session, and Discard puts it back", () => {
    beginSession();
    render(<SidebarStartCollapsedRow {...LIVE_ROW} />);

    fireEvent.click(screen.getByRole("switch", SWITCH));
    expect(historyDepth()).toBe(1);

    useLayoutEditorStore.getState().undo();
    expect(useLayoutStore.getState().arrangement.sidebarStartCollapsed).toBe(
      false,
    );

    useLayoutEditorStore.getState().redo();
    expect(useLayoutStore.getState().arrangement.sidebarStartCollapsed).toBe(
      true,
    );

    useLayoutEditorStore.getState().discard();
    expect(useLayoutStore.getState().arrangement.sidebarStartCollapsed).toBe(
      false,
    );
  });
});

describe("the Buttons by the task title row", () => {
  const REVERT = { name: "Reset buttons by the task title to default: None" };
  const stored = () => useLayoutStore.getState().arrangement.taskTitleActions;

  it("ticks an action into the stored list in the menu's order, and puts the list back empty", () => {
    render(<AreaRows surface="sidebar" place="leading" />);
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map((box) => box.closest("label")?.textContent)).toEqual([
      "Dashboard",
      "Worker office",
      "Bots in 3D",
      "Clean up worktrees",
    ]);
    expect(screen.queryByRole("button", REVERT)).toBeNull();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Clean up worktrees" }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Dashboard" }));
    expect(stored()).toEqual(["dashboard", "cleanUpWorktrees"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Dashboard" }));
    expect(stored()).toEqual(["cleanUpWorktrees"]);

    fireEvent.click(screen.getByRole("button", REVERT));
    expect(stored()).toEqual([]);
    expect(screen.queryByRole("button", REVERT)).toBeNull();
  });

  it("is one undo step in a session", () => {
    beginSession();
    render(<AreaRows surface="sidebar" place="leading" />);

    fireEvent.click(screen.getByRole("checkbox", { name: "Worker office" }));
    expect(historyDepth()).toBe(1);

    useLayoutEditorStore.getState().undo();
    expect(stored()).toEqual([]);
  });
});

describe("<SidebarSideRow />", () => {
  it("draws Left / Right over the stored side", () => {
    render(<SidebarSideRow {...LIVE_ROW} />);

    const options = Array.from(
      screen
        .getByRole("radiogroup", { name: "Sidebar side" })
        .querySelectorAll("[role='radio']"),
    );
    expect(options.map((node) => node.textContent)).toEqual(["Left", "Right"]);
    expect(options.map((node) => node.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
    ]);
    expect(screen.getByText("Side")).toBeTruthy();
  });

  it("writes the store at rest", () => {
    render(<SidebarSideRow {...LIVE_ROW} />);

    pick("Sidebar side", "Left");

    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("left");
    expect(historyDepth()).toBe(0);
  });

  it("is one undo step in a session, and Discard puts it back", () => {
    beginSession();
    render(<SidebarSideRow {...LIVE_ROW} />);

    pick("Sidebar side", "Left");
    expect(historyDepth()).toBe(1);

    useLayoutEditorStore.getState().undo();
    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("right");

    useLayoutEditorStore.getState().redo();
    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("left");

    useLayoutEditorStore.getState().discard();
    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("right");
  });

  it("offers a revert only while the side differs from the shipped one", () => {
    render(<SidebarSideRow {...LIVE_ROW} />);
    expect(
      screen.queryByRole("button", {
        name: "Reset sidebar side to default",
      }),
    ).toBeNull();

    pick("Sidebar side", "Left");
    fireEvent.click(
      screen.getByRole("button", { name: "Reset sidebar side to default" }),
    );

    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("right");
    expect(
      screen.queryByRole("button", {
        name: "Reset sidebar side to default",
      }),
    ).toBeNull();
  });

  it("keeps focus in the row when its ↺ unmounts, moving it to a sibling control", () => {
    render(<SidebarSideRow {...LIVE_ROW} />);
    pick("Sidebar side", "Left");

    const revertButton = screen.getByRole("button", {
      name: "Reset sidebar side to default",
    });
    const row = revertButton.closest("[data-layout-form-row]");
    if (row === null)
      throw new Error("expected a data-layout-form-row ancestor");
    revertButton.focus();
    fireEvent.click(revertButton);

    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("right");
    expect(
      screen.queryByRole("button", {
        name: "Reset sidebar side to default",
      }),
    ).toBeNull();
    expect(row.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("<ReadingWidthRow />", () => {
  it("draws Comfortable / Wide over the stored width", () => {
    render(<ReadingWidthRow {...LIVE_ROW} />);

    const options = Array.from(
      screen
        .getByRole("radiogroup", { name: "Reading width" })
        .querySelectorAll("[role='radio']"),
    );
    expect(options.map((node) => node.textContent)).toEqual([
      "Comfortable",
      "Wide",
    ]);
    expect(options.map((node) => node.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
  });

  it("writes arrangement.readingWidth", () => {
    render(<ReadingWidthRow {...LIVE_ROW} />);

    pick("Reading width", "Wide");

    expect(useLayoutStore.getState().arrangement.readingWidth).toBe("wide");
    expect(historyDepth()).toBe(0);
  });

  it("offers a revert only while wide, and it restores comfortable", () => {
    render(<ReadingWidthRow {...LIVE_ROW} />);
    expect(
      screen.queryByRole("button", {
        name: "Reset reading width to default: Comfortable",
      }),
    ).toBeNull();

    pick("Reading width", "Wide");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset reading width to default: Comfortable",
      }),
    );

    expect(useLayoutStore.getState().arrangement.readingWidth).toBe(
      "comfortable",
    );
    expect(
      screen.queryByRole("button", {
        name: "Reset reading width to default: Comfortable",
      }),
    ).toBeNull();
  });
});

describe("the Highlight unread messages row", () => {
  it("is offered in the installed app, and undo takes one choice back", () => {
    setMobileApp(true);
    beginSession();
    render(<AreaRows surface="agent" place="leading" />);

    pick("Highlight unread messages", "Important only");
    expect(useLayoutStore.getState().arrangement.highlightUnread).toBe(
      "worth-reading",
    );
    expect(historyDepth()).toBe(1);

    act(() => useLayoutEditorStore.getState().undo());

    expect(useLayoutStore.getState().arrangement.highlightUnread).toBe("all");
  });

  it("offers a revert only while the value differs from the shipped default", () => {
    render(<AreaRows surface="agent" place="leading" />);
    const revert = {
      name: "Reset highlight unread messages to default: All updates",
    };
    expect(screen.queryByRole("button", revert)).toBeNull();

    pick("Highlight unread messages", "Important only");
    fireEvent.click(screen.getByRole("button", revert));

    expect(useLayoutStore.getState().arrangement.highlightUnread).toBe("all");
    expect(screen.queryByRole("button", revert)).toBeNull();
  });
});

/**
 * The slider row beneath Reading width - always drawn, one level in, and
 * disabled with its reason while Comfortable is picked (C5: the slider does
 * not come and go with the choice above it), floored at 1024 (today's fixed
 * wide column) and reverting to it. Drawn through the registry, as the form
 * draws it, since which of those it is IS the registry's answer.
 */
describe("the Wide column width row", () => {
  function withWideReading(): void {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        readingWidth: "wide",
      },
    });
  }

  it("stays drawn, disabled and saying why, while reading width is comfortable", () => {
    render(<AreaRows surface="chat" place="leading" />);

    const row = screen
      .getByText("Wide column width")
      .closest("[data-layout-form-row]");
    expect(row?.getAttribute("data-row-depth")).toBe("1");
    expect(row?.getAttribute("data-row-availability")).toBe("disabled");
    // What the width would be, still said while it does nothing.
    expect(
      screen.getByText("1024px. Never wider than the pane it is in."),
    ).toBeTruthy();
    const reason = screen.getByText("Set Reading width to Wide to use this.");
    expect(reason.getAttribute("data-row-availability")).toBe("disabled");
    const group = controlGroupOf("Wide column width");
    expect(group.disabled).toBe(true);
    expect(group.getAttribute("aria-describedby")).toBe(reason.id);
    // A thumb is not a form control: the row tells the slider itself.
    expect(
      screen
        .getByRole("slider", { name: "Wide column width" })
        .hasAttribute("data-disabled"),
    ).toBe(true);
  });

  it("becomes operable, with no status, once reading width is wide", () => {
    withWideReading();
    render(<AreaRows surface="chat" place="leading" />);

    expect(
      screen
        .getByText("Wide column width")
        .closest("[data-layout-form-row]")
        ?.getAttribute("data-row-availability"),
    ).toBe("live");
    expect(
      screen.queryByText("Set Reading width to Wide to use this."),
    ).toBeNull();
    expect(controlGroupOf("Wide column width").disabled).toBe(false);
    expect(
      screen
        .getByRole("slider", { name: "Wide column width" })
        .hasAttribute("data-disabled"),
    ).toBe(false);
  });

  it("draws the slider at the stored width, with no revert at the default", () => {
    withWideReading();

    render(<AreaRows surface="chat" place="leading" />);

    const slider = screen.getByRole("slider", { name: "Wide column width" });
    expect(slider.getAttribute("aria-valuenow")).toBe("1024");
    expect(
      screen.queryByRole("button", {
        name: "Reset wide column width to default: 1024px",
      }),
    ).toBeNull();
  });

  it("offers a revert once the width differs from the default, and it restores 1024", () => {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        readingWidth: "wide",
        wideReadingWidthPx: 1600,
      },
    });

    render(<AreaRows surface="chat" place="leading" />);

    const slider = screen.getByRole("slider", { name: "Wide column width" });
    expect(slider.getAttribute("aria-valuenow")).toBe("1600");

    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset wide column width to default: 1024px",
      }),
    );

    expect(useLayoutStore.getState().arrangement.wideReadingWidthPx).toBe(1024);
  });
});

describe("<TabOverflowRow />", () => {
  /** The shipped strip is vertical, where overflow has nothing to fit. */
  function withTopTabs(): void {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        tabStripPlacement: "top",
      },
    });
  }

  it("draws Scroll / Shrink to fit over the stored layout", () => {
    render(<TabOverflowRow {...LIVE_ROW} />);

    const options = Array.from(
      screen
        .getByRole("radiogroup", { name: "Tab overflow" })
        .querySelectorAll("[role='radio']"),
    );
    expect(options.map((node) => node.textContent)).toEqual([
      "Scroll",
      "Shrink to fit",
    ]);
    expect(options.map((node) => node.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
    expect(screen.getByText("Tab overflow")).toBeTruthy();
  });

  it("is enabled with no status while the tabs sit at the top", () => {
    withTopTabs();
    render(<AreaRows surface="topBar" place="leading" />);

    const options = screen
      .getByRole("radiogroup", { name: "Tab overflow" })
      .querySelectorAll<HTMLButtonElement>("[role='radio']");
    // Off by the row's fieldset, which `:disabled` reads and the button's own
    // `disabled` attribute does not.
    expect(options.length).toBeGreaterThan(0);
    expect([...options].some((option) => option.matches(":disabled"))).toBe(
      false,
    );
    expect(screen.queryByText("Set Placement to Top to use this.")).toBeNull();
    expect(controlGroupOf("Tab overflow").disabled).toBe(false);
  });

  it("is disabled with a reason while the tabs sit at a side, the shipped default, which never scrolls or shrinks its own", () => {
    render(<AreaRows surface="topBar" place="leading" />);

    const options = screen
      .getByRole("radiogroup", { name: "Tab overflow" })
      .querySelectorAll<HTMLButtonElement>("[role='radio']");
    expect([...options].every((option) => option.matches(":disabled"))).toBe(
      true,
    );
    const reason = screen.getByText("Set Placement to Top to use this.");
    expect(reason.getAttribute("data-row-availability")).toBe("disabled");
    const group = controlGroupOf("Tab overflow");
    expect(group.disabled).toBe(true);
    expect(group.getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("writes the store at rest, with no history", () => {
    render(<TabOverflowRow {...LIVE_ROW} />);

    pick("Tab overflow", "Shrink to fit");

    expect(useLayoutStore.getState().arrangement.taskTabLayout).toBe("shrink");
    expect(historyDepth()).toBe(0);
  });

  it("is one undo step in a session, and Discard puts it back", () => {
    beginSession();
    render(<TabOverflowRow {...LIVE_ROW} />);

    pick("Tab overflow", "Shrink to fit");
    expect(useLayoutStore.getState().arrangement.taskTabLayout).toBe("shrink");
    expect(historyDepth()).toBe(1);

    useLayoutEditorStore.getState().undo();
    expect(useLayoutStore.getState().arrangement.taskTabLayout).toBe("scroll");

    useLayoutEditorStore.getState().redo();
    expect(useLayoutStore.getState().arrangement.taskTabLayout).toBe("shrink");

    useLayoutEditorStore.getState().discard();
    expect(useLayoutStore.getState().arrangement.taskTabLayout).toBe("scroll");
  });

  it("offers a revert only while the value differs from the shipped default", () => {
    render(<TabOverflowRow {...LIVE_ROW} />);
    expect(
      screen.queryByRole("button", {
        name: "Reset tab overflow to default: Scroll",
      }),
    ).toBeNull();

    pick("Tab overflow", "Shrink to fit");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reset tab overflow to default: Scroll",
      }),
    );

    expect(useLayoutStore.getState().arrangement.taskTabLayout).toBe("scroll");
    expect(
      screen.queryByRole("button", {
        name: "Reset tab overflow to default: Scroll",
      }),
    ).toBeNull();
  });
});

describe("<ResourceReadingsRow /> (G7)", () => {
  it("draws the shipped default: off", () => {
    render(<ResourceReadings />);

    expect(
      screen
        .getByRole("switch", { name: "Readings on agent rows" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("stays operable while the Resource monitor itself is Hidden - it tunes the sidebar, not the monitor", () => {
    useLayoutStore.getState().setRegionValues("resourceMonitor", {
      shown: "hidden",
    });
    render(<ResourceReadings />);

    const toggle = screen.getByRole("switch", {
      name: "Readings on agent rows",
    });
    expect(toggle.hasAttribute("disabled")).toBe(false);

    fireEvent.click(toggle);

    expect(useLayoutStore.getState().overrides.resourceMonitor?.agentRows).toBe(
      true,
    );
    // The monitor's own Hidden is untouched by this write.
    expect(useLayoutStore.getState().overrides.resourceMonitor?.shown).toBe(
      "hidden",
    );
  });

  it("offers a revert only while it differs from the shipped default", () => {
    render(<ResourceReadings />);
    expect(
      screen.queryByRole("button", { name: "Reset readings on agent rows" }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("switch", { name: "Readings on agent rows" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reset readings on agent rows" }),
    );

    expect(
      useLayoutStore.getState().overrides.resourceMonitor?.agentRows,
    ).toBeUndefined();
    expect(
      screen.queryByRole("button", { name: "Reset readings on agent rows" }),
    ).toBeNull();
  });
});

describe("<ResourceReadingsRow /> Choose metrics link (L-174)", () => {
  it("in the inspector host, opens the Resource monitor's row expanded", () => {
    render(<ResourceReadings />);

    fireEvent.click(screen.getByRole("button", { name: "Choose metrics" }));

    const state = useLayoutEditorStore.getState();
    expect(state.area).toBe("statusBar");
    expect(state.selected).toBe("resourceMonitor");
    expect(state.openRows).toContain("resourceMonitor");
  });

  it("in the page host, navigates Settings to the Resource monitor's row instead", () => {
    const setSection = vi.fn();
    publishSettingsSurface(setSection);
    render(
      <LayoutFormHostContext value="page">
        <ResourceReadings />
      </LayoutFormHostContext>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Choose metrics" }));

    expect(setSection).toHaveBeenCalledExactlyOnceWith("appearance");
    expect(useSettingsSearchStore.getState().pendingReveal?.place).toEqual({
      kind: "region",
      regionId: "resourceMonitor",
    });
    // The docked editor's own selection is untouched by the page host.
    expect(useLayoutEditorStore.getState().selected).toBeNull();
  });
});

/**
 * Toolbar style is the Composer area's own row (C3): it styles every button on
 * the toolbar, so it is not Model's row even though it is stored in Model's
 * values, and no layout or setting makes it do nothing.
 */
describe("the Composer area's Toolbar style row", () => {
  function toolbarStyle(): string {
    const state = useLayoutStore.getState();
    return state.overrides.model?.toolbarStyle ?? "flat";
  }

  it("draws Flat / Bordered over the stored style, ahead of the area's lists", () => {
    render(<AreaRows surface="composer" place="leading" />);

    const options = within(
      screen.getByRole("radiogroup", { name: "Toolbar style" }),
    ).getAllByRole("radio");
    // Pictured options: each one's name is its aria-label.
    expect(options.map((node) => node.getAttribute("aria-label"))).toEqual([
      "Flat",
      "Bordered",
    ]);
    expect(options.map((node) => node.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
    ]);
    expect(controlGroupOf("Toolbar style").disabled).toBe(false);
  });

  /**
   * Each sample is the real toolbar chip under ITS option, not under the
   * stored one: the chip reads `model.toolbarStyle` through the override
   * seam, and a depiction that never laid its values over it drew the user's
   * own setting twice.
   */
  it("draws each sample at its own option's chrome, whichever is stored", () => {
    function sampleChipBordered(label: string): boolean {
      const card = within(
        screen.getByRole("radiogroup", { name: "Toolbar style" }),
      ).getByRole("radio", { name: label }).parentElement;
      const chip = card?.querySelector("[data-layout-depiction] button");
      if (!(chip instanceof HTMLButtonElement)) {
        throw new Error(`the ${label} sample draws no toolbar chip`);
      }
      return chip.className.split(/\s+/).includes("border-border");
    }

    for (const stored of ["flat", "bordered"] as const) {
      useLayoutStore.getState().setRegionValues("model", {
        toolbarStyle: stored,
      });
      render(<AreaRows surface="composer" place="leading" />);

      expect(sampleChipBordered("Flat"), `stored ${stored}`).toBe(false);
      expect(sampleChipBordered("Bordered"), `stored ${stored}`).toBe(true);
      cleanup();
    }
  });

  it("is drawn nowhere else", () => {
    render(<AreaRows surface="composer" place="trailing" />);

    expect(
      screen.queryByRole("radiogroup", { name: "Toolbar style" }),
    ).toBeNull();
  });

  it("writes Model's toolbarStyle, and offers a revert only while it differs from the shipped one", () => {
    render(<AreaRows surface="composer" place="leading" />);
    expect(
      screen.queryByRole("button", { name: "Revert Toolbar style" }),
    ).toBeNull();

    fireEvent.click(
      within(
        screen.getByRole("radiogroup", { name: "Toolbar style" }),
      ).getByRole("radio", { name: "Bordered" }),
    );

    expect(toolbarStyle()).toBe("bordered");
    fireEvent.click(
      screen.getByRole("button", { name: "Revert Toolbar style" }),
    );
    expect(toolbarStyle()).toBe("flat");
    expect(
      screen.queryByRole("button", { name: "Revert Toolbar style" }),
    ).toBeNull();
  });

  it("stays drawn and live in the installed mobile app, which styles the same buttons", () => {
    setMobileApp(true);
    render(<AreaRows surface="composer" place="leading" />);

    expect(controlGroupOf("Toolbar style").disabled).toBe(false);
    // No note or reason line under it.
    expect(document.querySelector("p[data-row-availability]")).toBeNull();
  });
});

describe("<RevertButton />", () => {
  it("still calls onRevert with no [data-sortable-id]/[data-layout-form-row] row ancestor", () => {
    const onRevert = vi.fn();
    render(<RevertButton onRevert={onRevert} label="Revert something" />);

    fireEvent.click(screen.getByRole("button", { name: "Revert something" }));

    expect(onRevert).toHaveBeenCalledOnce();
  });
});

describe("in the installed mobile app", () => {
  /** Every area row only the desktop layout draws, where the registry puts it. */
  function DesktopLayoutRows(): ReactNode {
    return (
      <>
        <AreaRows surface="topBar" place="leading" />
        <AreaRows surface="sidebar" place="leading" />
        <AreaRows surface="sidebar" place="trailing" />
        <AreaRows surface="chat" place="leading" />
      </>
    );
  }

  it("draws none of the desktop-layout rows (S-39), only Side tab view, which its phone strip reads", () => {
    setMobileApp(true);
    render(<DesktopLayoutRows />);

    expect(document.querySelectorAll("[data-layout-form-row]")).toHaveLength(1);
    expect(controlGroupOf("Side tab view").disabled).toBe(false);
  });

  describe("and a narrow browser tab, the same layout the window can widen out of", () => {
    let originalInnerWidth: number;

    beforeEach(() => {
      originalInnerWidth = window.innerWidth;
      window.innerWidth = 500;
      // Tabs at the top, so Tab overflow is one of the live rows checked.
      useLayoutStore.setState({
        ...DEFAULT_LAYOUT_SNAPSHOT,
        arrangement: {
          ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
          tabStripPlacement: "top",
        },
      });
    });

    afterEach(() => {
      window.innerWidth = originalInnerWidth;
    });

    it("leaves Side tab view live with the tabs at the top, for its phone strip", () => {
      render(<DesktopLayoutRows />);

      expect(controlGroupOf("Side tab view").disabled).toBe(false);
    });

    it("keeps each of those rows, live, with a note that it applies on wider windows", () => {
      render(<DesktopLayoutRows />);

      for (const label of [
        "Placement",
        "Tab overflow",
        "Side",
        "Collapsed in new tasks",
        "Readings on agent rows",
        "Reading width",
      ]) {
        const row = screen.getByText(label).closest("[data-layout-form-row]");
        expect(row, label).not.toBeNull();
        const note = row?.querySelector("[data-row-availability]");
        expect(note?.getAttribute("data-row-availability"), label).toBe("live");
        expect(note?.textContent, label).toContain("Applies on wider windows.");
      }
    });
  });
});
