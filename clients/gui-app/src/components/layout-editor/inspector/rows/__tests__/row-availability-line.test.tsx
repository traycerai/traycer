import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LayoutFormHostContext,
  type LayoutFormHost,
} from "@/components/layout-editor/inspector/layout-form-host";
import { RowAvailabilityLine } from "@/components/layout-editor/inspector/rows/row-availability-line";
import {
  disabledBy,
  liveWithNote,
  type RowJump,
} from "@/components/layout-editor/regions/row-availability";
import { publishSettingsSurface } from "@/components/settings/__tests__/settings-surface-fixture";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

/**
 * The one shell a row's availability is drawn with: the reason in the
 * description slot, and the controller's link where it is out of sight. A
 * link to ANOTHER settings page would end the editor session the user is
 * editing in, so it is a page-host affordance; a link to a layout row works
 * in both hosts, each landing on the row its own way.
 */

const SETTINGS_JUMP: RowJump = {
  kind: "settings",
  section: "general",
  anchor: "general-voice-input",
  label: "Open General settings",
};
const REGION_JUMP: RowJump = {
  kind: "layout-region",
  regionId: "contextUsage",
  row: null,
  label: "Go to Context usage",
};
const ROW_JUMP: RowJump = {
  kind: "layout-region",
  regionId: "usageLimits",
  row: "codex",
  label: "Go to Codex",
};

function renderLine(host: LayoutFormHost, jump: RowJump | null): void {
  render(
    <LayoutFormHostContext value={host}>
      <RowAvailabilityLine
        id="reason"
        availability={disabledBy("Turn this on first.", jump)}
        layoutClassName={null}
      />
    </LayoutFormHostContext>,
  );
}

beforeEach(() => {
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
  useLayoutEditorStore.getState().endSession();
});

afterEach(() => {
  cleanup();
  setSystemTabModalApi(null);
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
  useLayoutEditorStore.getState().endSession();
});

describe("a disabled row's reason", () => {
  it("is the text alone when it names no controller out of sight", () => {
    renderLine("page", null);

    expect(screen.getByText("Turn this on first.").id).toBe("reason");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("draws a live row's note the same way, with no link", () => {
    render(
      <RowAvailabilityLine
        id="note"
        availability={liveWithNote("Applies on wider windows.")}
        layoutClassName={null}
      />,
    );

    expect(
      screen
        .getByText("Applies on wider windows.")
        .getAttribute("data-row-availability"),
    ).toBe("live");
  });
});

describe("a link to another settings page", () => {
  it("is a link on the Settings page host, and arms the row's reveal before navigating", () => {
    const setSection = vi.fn();
    publishSettingsSurface(setSection);
    renderLine("page", SETTINGS_JUMP);

    fireEvent.click(
      screen.getByRole("button", { name: "Open General settings" }),
    );

    expect(setSection).toHaveBeenCalledExactlyOnceWith("general");
    expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
      section: "general",
      anchor: "general-voice-input",
      place: null,
    });
  });

  it("drops the request when no Settings surface can be reached", () => {
    setSystemTabModalApi(null);
    useSettingsSearchStore
      .getState()
      .requestReveal("appearance", "appearance-zoom");
    renderLine("page", SETTINGS_JUMP);

    fireEvent.click(
      screen.getByRole("button", { name: "Open General settings" }),
    );

    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
  });

  it("is not drawn in the editor host, which it would end the session to follow", () => {
    renderLine("inspector", SETTINGS_JUMP);

    expect(screen.getByText("Turn this on first.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("a link to a row in the layout form", () => {
  it("lands on the row from the Settings page host the way a search result does", () => {
    const setSection = vi.fn();
    publishSettingsSurface(setSection);
    renderLine("page", REGION_JUMP);

    fireEvent.click(
      screen.getByRole("button", { name: "Go to Context usage" }),
    );

    expect(setSection).toHaveBeenCalledExactlyOnceWith("appearance");
    expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
      section: "appearance",
      anchor: null,
      place: { kind: "region", regionId: "contextUsage" },
    });
  });

  it("lands on a list row inside the region when that row is the controller, from the Settings page host", () => {
    const setSection = vi.fn();
    publishSettingsSurface(setSection);
    renderLine("page", ROW_JUMP);

    fireEvent.click(screen.getByRole("button", { name: "Go to Codex" }));

    expect(setSection).toHaveBeenCalledExactlyOnceWith("appearance");
    expect(useSettingsSearchStore.getState().pendingReveal?.place).toEqual({
      kind: "region-row",
      regionId: "usageLimits",
      row: "codex",
    });
  });

  it("opens the row's area in the editor host, with the row selected, without leaving it", () => {
    const setSection = vi.fn();
    publishSettingsSurface(setSection);
    renderLine("inspector", REGION_JUMP);

    fireEvent.click(
      screen.getByRole("button", { name: "Go to Context usage" }),
    );

    expect(setSection).not.toHaveBeenCalled();
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
    expect(useLayoutEditorStore.getState().area).toBe("chat");
    expect(useLayoutEditorStore.getState().selected).toBe("contextUsage");
  });
});
