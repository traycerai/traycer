import { act, render } from "@testing-library/react";
import type { ToasterProps } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/sonner";
import { createThemeFromPreset } from "@/lib/themes/theme-library";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

type SonnerToasterSpy = (props: ToasterProps) => void;

const sonnerToasterProps = vi.hoisted(() => vi.fn<SonnerToasterSpy>());

vi.mock("sonner", () => ({
  Toaster: (props: ToasterProps) => {
    sonnerToasterProps(props);
    return null;
  },
}));

function resetThemeState(): void {
  window.localStorage.clear();
  useThemeLibraryStore.setState({
    version: 2,
    themes: [],
    selected: { light: null, dark: null },
    contrast: 100,
    draft: null,
    error: null,
  });
  useSettingsStore.setState({ theme: "dark", themePreset: "neutral" });
}

describe("<Toaster />", () => {
  beforeEach(() => {
    sonnerToasterProps.mockClear();
    resetThemeState();
  });

  it("enables close buttons by default", () => {
    render(<Toaster />);

    expect(lastSonnerToasterProps().closeButton).toBe(true);
  });

  it("hides close buttons until toast hover or focus for a fine pointer", () => {
    render(<Toaster />);

    const classNames = lastSonnerToasterProps().toastOptions?.classNames;
    const closeButton = closeButtonTokens();

    expect(classNames?.toast).toContain("group/toast");
    expect(closeButton).toContain("not-pointer-coarse:opacity-0");
    expect(closeButton).toContain("not-pointer-coarse:pointer-events-none");
    expect(closeButton).toContain("group-hover/toast:opacity-100");
    expect(closeButton).toContain("group-focus-within/toast:opacity-100");
  });

  it("leaves close buttons visible and tappable for a coarse pointer", () => {
    render(<Toaster />);

    // Every hiding utility is scoped to `not-pointer-coarse`, so for a coarse
    // pointer nothing overrides sonner's always-visible default - except for the
    // back toasts of a collapsed stack, which sonner has already made
    // invisible. The real media query is exercised in
    // `browser-tests/toast-close-button-touch.spec.ts`.
    const hides = closeButtonTokens().filter((token) =>
      /(^|:)(opacity-0|pointer-events-none)$/.test(token),
    );
    expect(hides).toEqual([
      "not-pointer-coarse:pointer-events-none",
      "not-pointer-coarse:opacity-0",
      "group-data-[expanded=false]/toast:group-data-[front=false]/toast:pointer-events-none",
    ]);
    expect(closeButtonTokens()).toEqual(
      expect.arrayContaining([
        "pointer-coarse:after:absolute",
        "pointer-coarse:after:size-11",
      ]),
    );
  });

  it("allows callers to opt out of close buttons", () => {
    render(<Toaster closeButton={false} />);

    expect(lastSonnerToasterProps().closeButton).toBe(false);
  });

  it("passes Traycer's resolved theme to Sonner and updates when the theme or draft changes", () => {
    useSettingsStore.setState({ theme: "light", themePreset: "neutral" });

    render(<Toaster />);

    expect(lastSonnerToasterProps().theme).toBe("light");

    act(() => {
      useSettingsStore.getState().setTheme("dark");
    });

    expect(lastSonnerToasterProps().theme).toBe("dark");

    act(() => {
      useThemeLibraryStore
        .getState()
        .setDraft(createThemeFromPreset("neutral", "light"));
    });

    expect(lastSonnerToasterProps().theme).toBe("light");

    act(() => {
      useThemeLibraryStore.getState().setDraft(null);
    });

    expect(lastSonnerToasterProps().theme).toBe("dark");
  });

  it("allows callers to override the theme prop explicitly", () => {
    render(<Toaster theme="light" />);

    expect(lastSonnerToasterProps().theme).toBe("light");
  });
});

function closeButtonTokens(): string[] {
  const closeButton =
    lastSonnerToasterProps().toastOptions?.classNames?.closeButton;
  if (closeButton === undefined) {
    throw new Error("Expected a close button class name.");
  }
  return closeButton.split(/\s+/);
}

function lastSonnerToasterProps(): ToasterProps {
  const lastCall = sonnerToasterProps.mock.lastCall;
  if (lastCall === undefined) {
    throw new Error("Expected Sonner Toaster to be rendered.");
  }
  const [props] = lastCall;
  return props;
}
