import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutFormHostContext } from "@/components/layout-editor/inspector/layout-form-host";
import {
  PresetsBlock,
  ResetLayoutButton,
} from "@/components/layout-editor/inspector/presets-block";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { LAYOUT_PRESET_IDS, PRESET_LABELS } from "@/lib/layout/layout-presets";
import { EMPTY_THEME_LIBRARY } from "@/lib/themes/theme-library-operations";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { DEFAULT_SIDEBAR_WIDTH_PX } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

const toast = vi.hoisted(() => Object.assign(vi.fn(), { dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

beforeEach(() => {
  window.localStorage.clear();
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
  });
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useThemeLibraryStore.setState(EMPTY_THEME_LIBRARY);
  useLayoutEditorStore.getState().endSession();
  toast.mockClear();
  toast.dismiss.mockClear();
});

/** A preset's control: the button laid over its card. */
function applyButton(name: string): HTMLElement {
  return screen.getByRole("button", { name: `Apply ${name}` });
}

/** What the person sees as the card: the control's sibling content holds the picture, name and caption. */
function cardOf(name: string): HTMLElement {
  const card = applyButton(name).parentElement;
  if (card === null) throw new Error(`Apply ${name} has no card`);
  return card;
}

afterEach(() => {
  cleanup();
  useLayoutEditorStore.getState().endSession();
});

describe("applying a preset offers an Undo (L-133 overturned)", () => {
  it("stops watching the outgoing preset toast when the account changes", () => {
    useAuthStore.setState({
      contextMetadata: { userId: "user-a", username: "user-a" },
    });
    render(<PresetsBlock reveal={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Apply Compact" }));
    act(() =>
      useAuthStore.setState({
        contextMetadata: { userId: "user-b", username: "user-b" },
      }),
    );
    act(() =>
      useLayoutStore.getState().setRegionValues("mic", { shown: "hidden" }),
    );
    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it("puts back the values alone, so a later arrangement change survives", () => {
    render(<PresetsBlock reveal={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Apply Compact" }));

    expect(toast).toHaveBeenCalledTimes(1);
    const [message, options] = toast.mock.calls[0] as [
      string,
      {
        readonly action: {
          readonly label: string;
          readonly onClick: () => void;
        };
      },
    ];
    expect(message).toBe("Compact applied. Placement, order and panels kept.");
    expect(options.action.label).toBe("Undo");
    expect(useLayoutStore.getState().basePreset).toBe("compact");

    // An arrangement change made AFTER the apply, before Undo is pressed.
    act(() => {
      useLayoutStore.getState().setArrangement({
        ...useLayoutStore.getState().arrangement,
        tabStripPlacement: "right",
      });
    });

    act(() => {
      options.action.onClick();
    });

    expect(useLayoutStore.getState().basePreset).toBe("default");
    expect(useLayoutStore.getState().overrides).toEqual({});
    // The apply never touched the arrangement, so Undo (which only restores
    // basePreset/overrides) leaves the later arrangement change in place.
    expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
      "right",
    );
  });
});

function PresetsAndReset(): ReactNode {
  return (
    <>
      <PresetsBlock reveal={vi.fn()} />
      <ResetLayoutButton />
    </>
  );
}

function toastAction(): { readonly onClick: () => void } {
  const [, options] = toast.mock.calls[0] as [
    string,
    { readonly action: { readonly onClick: () => void } },
  ];
  return options.action;
}

describe("the apply toast is only good while its values are the ones it wrote (item 1)", () => {
  it.each([
    {
      change: "an editor discard",
      inSession: true,
      act: () => {
        act(() => {
          useLayoutEditorStore.getState().discard();
        });
      },
    },
    {
      change: "Reset layout",
      inSession: false,
      act: () => {
        fireEvent.click(screen.getByRole("button", { name: "Reset layout…" }));
        fireEvent.click(screen.getByTestId("confirm-action"));
      },
    },
    {
      change: "a later value edit",
      inSession: false,
      act: () => {
        act(() => {
          useLayoutStore.getState().setRegionValues("mic", { shown: "hidden" });
        });
      },
    },
  ])("dismisses on $change, and a later Undo changes nothing", (testCase) => {
    if (testCase.inSession) {
      act(() => {
        useLayoutEditorStore.getState().beginSession({
          entry: "pointer",
          source: "direct_ui",
          startedAt: 0,
          origin: { kind: "tab" },
        });
      });
    }
    render(<PresetsAndReset />);
    fireEvent.click(screen.getByRole("button", { name: "Apply Compact" }));
    const action = toastAction();

    // Each row wraps its own step: Reset's two clicks must render the
    // confirm in between, which one enclosing `act` would batch away.
    testCase.act();

    expect(toast.dismiss).toHaveBeenCalledWith("layout-preset-applied");
    const before = useLayoutStore.getState();
    act(() => {
      action.onClick();
    });
    expect(useLayoutStore.getState()).toBe(before);
  });
});

describe("Reset layout's confirm, in both hosts (L-20, P-6)", () => {
  it.each(["page", "inspector"] as const)(
    "opens 'Reset layout?', Cancel leaves the layout, and Reset layout resets it (%s)",
    (host) => {
      act(() => {
        useLayoutStore.getState().setArrangement({
          ...DEFAULT_ARRANGEMENT,
          tabStripPlacement: "right",
          showWorkers: true,
          botsOrdering: { field: "name", direction: "asc" },
        });
      });
      render(
        <LayoutFormHostContext value={host}>
          <ResetLayoutButton />
        </LayoutFormHostContext>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Reset layout…" }));
      expect(screen.getByRole("dialog")).not.toBeNull();
      expect(screen.getByText("Reset layout?")).not.toBeNull();
      // The one thing the hosts differ by: the editor can undo it.
      expect(
        screen
          .getByRole("dialog")
          .textContent.includes("In the editor you can undo this with"),
      ).toBe(host === "inspector");

      fireEvent.click(screen.getByTestId("confirm-cancel"));
      expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
        "right",
      );
      expect(screen.queryByRole("dialog")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Reset layout…" }));
      fireEvent.click(screen.getByTestId("confirm-action"));

      expect(useLayoutStore.getState().arrangement.tabStripPlacement).toBe(
        DEFAULT_ARRANGEMENT.tabStripPlacement,
      );
      expect(useLayoutStore.getState().arrangement.showWorkers).toBe(false);
      expect(useLayoutStore.getState().arrangement.botsOrdering).toBeNull();
    },
  );
});

describe("Reset layout and what is not layout", () => {
  it("leaves the themes and the fonts as they are", () => {
    useSettingsStore.setState({ uiFontFamily: "Inter", codeFontSize: 14 });
    useThemeLibraryStore.setState({
      selected: { light: null, dark: "dracula" },
      promptFontSize: 18,
      contrast: 110,
    });
    const settings = useSettingsStore.getState();
    const library = useThemeLibraryStore.getState();
    act(() => {
      useLayoutStore.getState().setArrangement({
        ...DEFAULT_ARRANGEMENT,
        sidebarSide: "left",
      });
    });
    render(<ResetLayoutButton />);
    fireEvent.click(screen.getByRole("button", { name: "Reset layout…" }));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("right");
    expect(useSettingsStore.getState()).toBe(settings);
    expect(useThemeLibraryStore.getState()).toBe(library);
  });
});

describe("Reset layout… tracks resetWouldChange, not just the visible dot (item 6)", () => {
  it("stays disabled for a dividerSeq-only difference, and enables for a stored-choice-only one", () => {
    act(() => {
      useLayoutStore.getState().setArrangement({
        ...DEFAULT_ARRANGEMENT,
        dividerSeq: DEFAULT_ARRANGEMENT.dividerSeq + 3,
      });
    });
    render(<ResetLayoutButton />);
    expect(
      screen
        .getByRole("button", { name: "Reset layout…" })
        .hasAttribute("disabled"),
    ).toBe(true);

    act(() => {
      useLayoutStore.getState().setArrangement({
        ...useLayoutStore.getState().arrangement,
        shownProfiles: {
          "host-1": { [DEFAULT_ARRANGEMENT.usageProviders[0]]: ["profile-1"] },
        },
      });
    });
    expect(
      screen
        .getByRole("button", { name: "Reset layout…" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});

describe("the presets grid: three cards in one row, in both hosts (R2-B)", () => {
  it.each(["page", "inspector"] as const)(
    "renders Default, Compact and Detailed in a single grid-cols-3 row (%s)",
    (host) => {
      render(
        <LayoutFormHostContext value={host}>
          <PresetsBlock reveal={vi.fn()} />
        </LayoutFormHostContext>,
      );

      const grid = screen
        .getByTestId("layout-presets-block")
        .querySelector(".grid-cols-3");
      expect(grid).not.toBeNull();
      expect(grid?.children).toHaveLength(3);

      for (const presetId of LAYOUT_PRESET_IDS) {
        expect(
          screen.getByRole("button", {
            name: `Apply ${PRESET_LABELS[presetId]}`,
          }),
        ).not.toBeNull();
      }
    },
  );
});

describe("a preset card: one inert miniature, then the name and its aria-describedby caption (R2-B)", () => {
  it("every card holds exactly that, in that order", () => {
    render(<PresetsBlock reveal={vi.fn()} />);

    for (const presetId of LAYOUT_PRESET_IDS) {
      const name = PRESET_LABELS[presetId];
      const control = applyButton(name);
      const card = cardOf(name);

      const miniatures = within(card).getAllByTestId("app-miniature");
      expect(miniatures).toHaveLength(1);
      expect(miniatures[0].hasAttribute("inert")).toBe(true);
      expect(card.children[0]).toBe(miniatures[0]);

      expect(within(card).getByText(name)).not.toBeNull();

      const captionId = control.getAttribute("aria-describedby");
      expect(captionId).not.toBeNull();
      const caption = document.getElementById(captionId ?? "");
      expect(caption).not.toBeNull();
      expect(card.contains(caption)).toBe(true);
      expect(caption?.textContent).not.toBe("");
    }
  });
});

describe("selected state: aria-current and the check mark on exactly the applied card (R2-B)", () => {
  it("marks only the basePreset's card, and no 'Last applied'/standalone 'Apply' text remains", () => {
    render(<PresetsBlock reveal={vi.fn()} />);

    for (const presetId of LAYOUT_PRESET_IDS) {
      const name = PRESET_LABELS[presetId];
      const card = cardOf(name);
      const selected = presetId === useLayoutStore.getState().basePreset;
      expect(applyButton(name).getAttribute("aria-current")).toBe(
        selected ? "true" : null,
      );
      if (selected) {
        expect(within(card).getByTestId("preset-applied-check")).not.toBeNull();
      } else {
        expect(within(card).queryByTestId("preset-applied-check")).toBeNull();
      }
    }

    expect(screen.queryByText("Last applied")).toBeNull();
    expect(screen.queryByText("Apply", { exact: true })).toBeNull();
  });

  it("moves aria-current and the check to the newly applied card", () => {
    render(<PresetsBlock reveal={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Apply Compact" }));

    const compactCard = cardOf("Compact");
    const defaultCard = cardOf("Default");
    expect(applyButton("Compact").getAttribute("aria-current")).toBe("true");
    expect(
      within(compactCard).getByTestId("preset-applied-check"),
    ).not.toBeNull();
    expect(applyButton("Default").getAttribute("aria-current")).toBeNull();
    expect(
      within(defaultCard).queryByTestId("preset-applied-check"),
    ).toBeNull();
  });
});

describe("keyboard applies a preset exactly like a click, as one undo step (R2-B)", () => {
  it.each(["{Enter}", " "] as const)(
    "key %j applies the preset, replaces density, and offers Undo alone when nothing is left to view",
    async (key) => {
      act(() => {
        useLayoutEditorStore.getState().beginSession({
          entry: "keyboard",
          source: "direct_ui",
          startedAt: 0,
          origin: { kind: "tab" },
        });
      });
      render(<PresetsBlock reveal={vi.fn()} />);

      applyButton("Compact").focus();
      await userEvent.keyboard(key);

      expect(useLayoutStore.getState().basePreset).toBe("compact");
      expect(useLayoutStore.getState().overrides).toEqual({});
      // One gesture on the editor's own stack, not one push per key + click.
      expect(useLayoutEditorStore.getState().history.past).toHaveLength(1);

      expect(toast).toHaveBeenCalledTimes(1);
      const [message, options] = toast.mock.calls[0] as [
        string,
        {
          readonly action: { readonly label: string };
          readonly cancel: undefined;
        },
      ];
      expect(message).toBe(
        "Compact applied. Placement, order and panels kept.",
      );
      expect(options.action.label).toBe("Undo");
      expect(options.cancel).toBeUndefined();
    },
  );

  it("ignores every other key", async () => {
    render(<PresetsBlock reveal={vi.fn()} />);
    applyButton("Compact").focus();
    await userEvent.keyboard("a");
    expect(useLayoutStore.getState().basePreset).toBe("default");
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("a preset's miniature draws that PRESET's density, not the current one (R2-B)", () => {
  it("Default's miniature folds the dock to chips while Detailed's shows full rows", () => {
    render(<PresetsBlock reveal={vi.fn()} />);

    const defaultMiniature = within(cardOf("Default")).getByTestId(
      "app-miniature",
    );
    const detailedMiniature = within(cardOf("Detailed")).getByTestId(
      "app-miniature",
    );

    expect(
      within(detailedMiniature).queryByTestId("app-frame-dock-chips"),
    ).toBeNull();
    expect(
      within(defaultMiniature).getByTestId("app-frame-dock-chips"),
    ).not.toBeNull();
  });
});

describe("a preset's miniature of the task's side column", () => {
  it("draws the task's name row above the row of panel icons", () => {
    render(<PresetsBlock reveal={vi.fn()} />);

    const miniature = within(cardOf("Default")).getByTestId("app-miniature");
    const icon = miniature.querySelector('[data-layout-depiction="rail"]');
    // The task's panel is the picture's one column drawn at the sidebar's
    // default width; the strip beside it names the task too.
    const panel = icon?.closest<HTMLElement>(
      `[style*="width: ${String(DEFAULT_SIDEBAR_WIDTH_PX)}px"]`,
    );
    if (icon === null || panel === null || panel === undefined) {
      throw new Error("the miniature has no task panel");
    }
    const name = within(panel).getByText("Sample agent");
    expect(
      name.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });
});

describe("what a preset replaces", () => {
  it("says what a preset replaces in the inspector and not on the page", () => {
    const { rerender } = render(<PresetsBlock reveal={() => undefined} />);
    expect(
      screen.getByText(/Applying a preset replaces display and style choices/),
    ).toBeTruthy();
    rerender(
      <LayoutFormHostContext value="page">
        <PresetsBlock reveal={() => undefined} />
      </LayoutFormHostContext>,
    );
    expect(
      screen.queryByText(
        /Applying a preset replaces display and style choices/,
      ),
    ).toBeNull();
  });
});
