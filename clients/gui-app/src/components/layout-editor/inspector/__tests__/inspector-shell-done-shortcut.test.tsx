import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InspectorShell } from "@/components/layout-editor/inspector/inspector-shell";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";

/**
 * Done's shortcut is the user's CURRENT close-tab binding, the chord
 * `closeLayoutEditorForCloseTabChord` actually answers to, not a fixed ⌘W.
 */
function renderShell(): void {
  render(<InspectorShell onExit={() => {}}>{null}</InspectorShell>);
}

beforeEach(() => {
  window.localStorage.clear();
  useLayoutEditorStore.getState().endSession();
  useKeybindingStore.getState().resetAll();
});

afterEach(() => {
  cleanup();
  useKeybindingStore.getState().resetAll();
  useLayoutEditorStore.getState().endSession();
});

describe("inspector Done shortcut", () => {
  it("shows the chord tab.close is currently bound to", async () => {
    act(() => {
      useKeybindingStore.getState().setBinding("tab.close", "mod+shift+q");
    });
    renderShell();

    await userEvent.hover(screen.getByRole("button", { name: "Done" }));

    expect((await screen.findByRole("tooltip")).textContent).toBe(
      `Done ${formatChordForDisplay("mod+shift+q")}`,
    );
  });

  it("shows no shortcut when tab.close is unbound", async () => {
    act(() => {
      useKeybindingStore.getState().clearBinding("tab.close");
    });
    renderShell();

    await userEvent.hover(screen.getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
