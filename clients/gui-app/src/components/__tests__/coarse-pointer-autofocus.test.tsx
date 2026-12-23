import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FontPicker } from "@/components/settings/controls/font-picker";
import { ThemePresetPicker } from "@/components/settings/controls/theme-preset-picker";

/**
 * Autofocus gated on the pointer, across the surfaces that open a list with a
 * search field above it.
 *
 * Both arms are pinned for every site because the coarse arm is invisible on
 * every developer's machine: a suite that only asserted "the field is focused"
 * would keep passing after the gate was deleted. The coarse arm also asserts
 * where focus DID land, which is what separates a gate from a regression -
 * declining Radix's open-autofocus without leaving focus somewhere valid takes
 * the surface away from a screen reader.
 *
 * These layers all open from a trigger that survives the open, so leaving
 * focus on that trigger is the correct destination. A dialog raised from a
 * menu that unmounts with it would need focus moved onto its own content
 * instead - see `use-coarse-pointer-open-autofocus.ts`.
 */

/**
 * The global test shim answers every media query with `matches: false`, which
 * is the fine-pointer arm. This narrows the coarse-pointer query alone so the
 * rest of the app's queries keep the shim's answer.
 */
function stubCoarsePointer(coarse: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

beforeEach(() => stubCoarsePointer(false));
afterEach(cleanup);

describe("settings theme preset picker", () => {
  /**
   * `focusTrigger` is the engine difference this hook turns on. Chromium
   * focuses a button on pointer activation; WebKit does not, and the shipping
   * mobile shell is a WKWebView. Both are exercised because declining is only
   * safe in the first case.
   */
  function openPicker(focusTrigger: boolean): {
    readonly trigger: HTMLElement;
  } {
    render(<ThemePresetPicker value="neutral" onChange={() => undefined} />);
    const trigger = screen.getByRole("button");
    if (focusTrigger) trigger.focus();
    fireEvent.click(trigger);
    return { trigger };
  }

  it("focuses the preset search when a fine pointer is driving", () => {
    openPicker(true);

    expect(document.activeElement).toBe(
      screen.getByLabelText("Search theme presets"),
    );
  });

  it("leaves the preset search alone on a coarse pointer", () => {
    stubCoarsePointer(true);
    const { trigger } = openPicker(true);

    expect(document.activeElement).not.toBe(
      screen.getByLabelText("Search theme presets"),
    );
    // Focus stayed on the still-mounted popover trigger, not on the body.
    expect(document.activeElement).toBe(trigger);
  });

  // The WebKit arm. Declining alone would leave focus on `body`, standing the
  // popover up with focus outside it - no screen-reader announcement and
  // nothing for the focus scope to hold. Focus moves onto the content instead.
  it("moves focus into the popover when the trigger never took it", () => {
    stubCoarsePointer(true);
    openPicker(false);

    expect(document.activeElement).not.toBe(
      screen.getByLabelText("Search theme presets"),
    );
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(
      document.querySelector('[data-slot="popover-content"]'),
    );
  });
});

describe("settings font picker", () => {
  function openPicker(focusTrigger: boolean): {
    readonly trigger: HTMLElement;
  } {
    render(
      <FontPicker
        value={null}
        onChange={() => undefined}
        options={[{ family: "Inter" }]}
        status="ready"
        onRetry={() => undefined}
        defaultLabel="System default"
        resetTooltip="Reset font"
        ariaLabel="UI font"
      />,
    );
    const trigger = screen.getByLabelText("UI font");
    if (focusTrigger) trigger.focus();
    fireEvent.click(trigger);
    return { trigger };
  }

  it("distinguishes loading, failure and a completed font lookup", () => {
    const retry = vi.fn();
    const picker = (status: "loading" | "failed" | "ready") => (
      <FontPicker
        value={null}
        onChange={() => undefined}
        options={[]}
        status={status}
        onRetry={retry}
        defaultLabel="System default"
        resetTooltip="Reset font"
        ariaLabel="UI font"
      />
    );
    const view = render(picker("loading"));
    fireEvent.click(screen.getByLabelText("UI font"));
    fireEvent.change(screen.getByLabelText("Search ui font"), {
      target: { value: "My Font" },
    });
    expect(screen.getByText("Loading fonts…")).toBeTruthy();
    expect(screen.queryByText('Use "My Font"')).toBeNull();
    view.rerender(picker("failed"));
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn’t load fonts.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
    view.rerender(picker("ready"));
    expect(screen.getByText('Use "My Font"')).toBeTruthy();
  });

  it("focuses the font search when a fine pointer is driving", () => {
    openPicker(true);

    expect(document.activeElement).toBe(
      screen.getByLabelText("Search ui font"),
    );
  });

  it("leaves the font search alone on a coarse pointer", () => {
    stubCoarsePointer(true);
    const { trigger } = openPicker(true);

    expect(document.activeElement).not.toBe(
      screen.getByLabelText("Search ui font"),
    );
    expect(document.activeElement).toBe(trigger);
  });
});
