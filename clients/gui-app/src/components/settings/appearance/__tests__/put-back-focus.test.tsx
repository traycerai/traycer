import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SurfaceSection } from "@/components/layout-editor/inspector/surface-section";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import { FontRows } from "@/components/settings/appearance/look-sections";
import { TerminalSection } from "@/components/settings/appearance/tools-sections";
import {
  DEFAULT_ARRANGEMENT,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * A put-back button leaves with the change it puts back. A keyboard user who
 * presses it stays where they were: on the control, the option now chosen, or
 * the name of a list or a row that has nothing to operate.
 */

vi.mock("@/hooks/runner/use-runner-installed-fonts-query", () => ({
  useRunnerInstalledFontsQuery: () => ({ data: [] }),
}));

function Surface(props: { readonly surface: SurfaceGroupId }): ReactNode {
  return (
    <SurfaceSection
      surface={props.surface}
      snapshot={useLayoutSnapshot()}
      openRows={[]}
      onToggleRow={() => {}}
      onSelectRow={null}
      selectedRow={null}
    />
  );
}

function arrange(patch: Partial<LayoutArrangement>): void {
  useLayoutStore
    .getState()
    .setArrangement({ ...DEFAULT_ARRANGEMENT, ...patch });
}

/** Presses the button from the keyboard, and it is gone. */
async function putBack(name: string): Promise<void> {
  const button = screen.getByRole("button", { name });
  act(() => {
    button.focus();
  });
  await userEvent.keyboard("{Enter}");
  expect(screen.queryByRole("button", { name })).toBeNull();
}

beforeEach(() => {
  window.localStorage.clear();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  setPhoneLayoutOnly(false);
});

describe("focus after a layout setting is put back", () => {
  it.each([
    ["usageLimits", "Usage limits"],
    ["resourceMonitor", "Resource monitor"],
  ] as const)("goes to the Show switch of %s", async (region, name) => {
    useLayoutStore.getState().setRegionValues(region, { shown: "hidden" });
    render(<Surface surface="statusBar" />);

    await putBack(`Revert ${name}`);

    expect(document.activeElement).toBe(
      screen.getByRole("switch", { name: `Show ${name}` }),
    );
  });

  it("goes to the heading of the list whose order it was", async () => {
    arrange({
      usageProviders: [...DEFAULT_ARRANGEMENT.usageProviders].reverse(),
    });
    render(<Surface surface="statusBar" />);

    await putBack("Revert Profiles order");

    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Profiles" }),
    );
  });

  it("goes to the name of a row that is off", async () => {
    // The shipped strip stands at a side, where Tab overflow does nothing.
    arrange({ taskTabLayout: "shrink" });
    render(<Surface surface="topBar" />);

    await putBack("Reset tab overflow to default: Scroll");

    expect(document.activeElement).toBe(screen.getByText("Tab overflow"));
  });

  it("goes to the option now chosen, not to the first", async () => {
    arrange({ tabStripPlacement: "right" });
    render(<Surface surface="topBar" />);

    await putBack("Reset tab placement to default: Left");

    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Left" }),
    );
  });
});

describe("focus after a font, a size or the cursor is put back", () => {
  it("goes to the cursor now chosen", async () => {
    useSettingsStore.setState({ terminalCursorStyle: "underline" });
    render(<TerminalSection />);

    await putBack("Revert Terminal cursor");

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Block" }),
    );
  });

  it("goes to the font's picker", async () => {
    useSettingsStore.setState({ codeFontFamily: "Inter" });
    render(<FontRows />);

    await putBack("Reset to default");

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Code font" }),
    );
  });

  it("goes to the size's field", async () => {
    useSettingsStore.setState({ codeFontSize: 20 });
    render(<FontRows />);

    await putBack("Reset to default");

    expect(document.activeElement).toBe(
      screen.getByRole("spinbutton", { name: "Code font size" }),
    );
  });

  it("goes to the field of a size that follows another", async () => {
    useSettingsStore.setState({ terminalFontSize: 20 });
    render(<TerminalSection />);

    await putBack("Follow code size");

    expect(document.activeElement).toBe(
      screen.getByRole("spinbutton", { name: "Terminal font size" }),
    );
  });

  it("leaves the size fields alone on touch, where one raises the keyboard", async () => {
    setPhoneLayoutOnly(true);
    useSettingsStore.setState({ codeFontSize: 20, terminalFontSize: 18 });
    render(
      <>
        <FontRows />
        <TerminalSection />
      </>,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Reset to default" }),
    );
    expect(document.activeElement?.tagName).not.toBe("INPUT");
    await userEvent.click(
      screen.getByRole("button", { name: "Follow code size" }),
    );
    expect(document.activeElement?.tagName).not.toBe("INPUT");
  });
});
