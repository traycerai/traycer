import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef, type ReactNode } from "react";
import {
  useSettingsLandingArea,
  useSettingsAreaStartsAtTop,
} from "@/components/settings/settings-master-detail-area";
import {
  useSettingsSearchStore,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";

afterEach(() => {
  cleanup();
  useSettingsSearchStore.setState({
    query: "",
    pendingReveal: null,
    handoffPending: false,
  });
});

function areaForAnchor(
  landing: SettingsRevealRequest,
): "themes" | "interface" | null {
  if (landing.anchor === "appearance-zoom") return "interface";
  if (landing.anchor === "appearance-theme-mode") return "themes";
  return null;
}

function ScrollHarness(props: { readonly area: string }): ReactNode {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useSettingsAreaStartsAtTop(rootRef, props.area);
  return (
    <div data-settings-panel-pane="" data-testid="pane">
      <div ref={rootRef}>
        <div hidden>
          <div role="tabpanel" aria-label="Nested">
            <div data-settings-area-body="" data-testid="nested-body">
              nested
            </div>
          </div>
        </div>
        <div
          role="tabpanel"
          hidden={props.area !== "themes"}
          aria-label="Themes"
        >
          <div data-settings-area-body="" data-testid="themes-body">
            themes
          </div>
        </div>
        <div
          role="tabpanel"
          hidden={props.area !== "interface"}
          aria-label="Interface"
        >
          <div data-settings-area-body="" data-testid="interface-body">
            interface
          </div>
        </div>
      </div>
    </div>
  );
}

describe("useSettingsLandingArea", () => {
  it("calls landOnArea only for its own section and a resolvable anchor", () => {
    const landOnArea =
      vi.fn<
        (landing: SettingsRevealRequest, area: "themes" | "interface") => void
      >();
    renderHook(() =>
      useSettingsLandingArea("appearance", areaForAnchor, "themes", landOnArea),
    );

    expect(landOnArea).not.toHaveBeenCalled();

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("layout", "appearance-zoom");
    });
    expect(landOnArea).not.toHaveBeenCalled();

    act(() => {
      useSettingsSearchStore.getState().requestReveal("appearance", null);
    });
    expect(landOnArea).not.toHaveBeenCalled();

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("appearance", "not-this-page");
    });
    expect(landOnArea).not.toHaveBeenCalled();

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("appearance", "appearance-zoom");
    });
    expect(landOnArea).toHaveBeenCalledExactlyOnceWith(
      useSettingsSearchStore.getState().pendingReveal,
      "interface",
    );
  });
});

describe("useSettingsAreaStartsAtTop", () => {
  it("rewinds the body on screen and the enclosing pane, and leaves a body inside a hidden ancestor", () => {
    const view = render(<ScrollHarness area="themes" />);
    const themesBody = screen.getByTestId("themes-body");
    const interfaceBody = screen.getByTestId("interface-body");
    const nestedBody = screen.getByTestId("nested-body");
    const pane = screen.getByTestId("pane");
    themesBody.scrollTop = 40;
    interfaceBody.scrollTop = 80;
    nestedBody.scrollTop = 60;
    pane.scrollTop = 25;

    view.rerender(<ScrollHarness area="interface" />);

    expect(interfaceBody.scrollTop).toBe(0);
    expect(pane.scrollTop).toBe(0);
    expect(themesBody.scrollTop).toBe(40);
    expect(nestedBody.scrollTop).toBe(60);
  });
});
