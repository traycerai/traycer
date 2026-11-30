import "../../../../../__tests__/test-browser-apis";
import type { ReactElement } from "react";
import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BrowserTileToolbar } from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import { PRIMARY_TILE_CHROME_CAPABILITIES } from "@/components/epic-canvas/renderers/tile-controller";
import { useElectronTabChrome } from "@/components/epic-canvas/renderers/use-electron-tile-chrome";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type {
  BrowserViewElectronTabControlAction,
  BrowserViewTileKey,
} from "@traycer-clients/shared/platform/browser-view";

const TILE_KEY: BrowserViewTileKey = {
  viewTabId: "view-1",
  paneId: "pane-1",
  tileInstanceId: "tile-1",
  pageSessionId: "session-1",
};

/**
 * Wires the real `useElectronTabChrome` hook into the real toolbar, so a
 * submit exercises the hook's own `navigateToUrl` rather than a mock of it
 * (`agent-browser-tile.test.tsx` mocks the hook, so it cannot see this bug).
 */
function AddressBarHarness(props: {
  readonly liveUrl: string;
  /** Page load flag the address draft watches. A submitted address ends when this falls. */
  readonly loading: boolean;
  readonly control: (
    action: BrowserViewElectronTabControlAction,
  ) => Promise<void>;
}): ReactElement {
  const chrome = useElectronTabChrome({
    profile: "primary",
    control: props.control,
    surfaceServices: null,
    tileKey: TILE_KEY,
    initialUrl: props.liveUrl,
    capabilities: PRIMARY_TILE_CHROME_CAPABILITIES,
    annotation: null,
    statusUrl: props.liveUrl,
    loading: props.loading,
    canGoBack: false,
    canGoForward: false,
    zoomPercent: 100,
    onAttemptedUrl: () => undefined,
  });
  return (
    <TooltipProvider>
      <BrowserTileToolbar
        controller={chrome.controller}
        pictureInPicture={null}
        loading={props.loading}
      />
    </TooltipProvider>
  );
}

function addressField(): HTMLInputElement {
  const field = screen.getByRole("textbox", { name: "Browser address" });
  if (!(field instanceof HTMLInputElement)) {
    throw new Error("expected the address field to be an <input>");
  }
  return field;
}

async function submitAddress(user: UserEvent, value: string): Promise<void> {
  const input = addressField();
  await user.clear(input);
  await user.type(input, `${value}{Enter}`);
}

describe("address bar submit routes through the real chrome hook", () => {
  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ browserSearchEngine: "google" });
  });

  it("reloads, and does not navigate, when Enter submits the exact current address", async () => {
    const control = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    const liveUrl = "https://example.com/dashboard";
    render(
      <AddressBarHarness liveUrl={liveUrl} control={control} loading={false} />,
    );

    await submitAddress(user, liveUrl);

    expect(control).toHaveBeenCalledExactlyOnceWith({ kind: "reload" });
  });

  it("reloads when Enter submits a bare host that canonicalizes to the current root URL", async () => {
    const control = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    // The live URL is already in its canonical `URL#href` form (trailing
    // slash on an empty path); typing the bare host with no scheme produces
    // `https://example.com` (no trailing slash) before canonicalization, so
    // this only reloads if the comparison runs both sides through
    // `parseHttpUrl(...).href` rather than comparing literal strings.
    const liveUrl = "https://example.com/";
    render(
      <AddressBarHarness liveUrl={liveUrl} control={control} loading={false} />,
    );

    await submitAddress(user, "example.com");

    expect(control).toHaveBeenCalledExactlyOnceWith({ kind: "reload" });
  });

  it("navigates, rather than reloads, when the submitted address differs from the current one only by a trailing slash on a non-root path", async () => {
    const control = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    // Canonicalization must not overreach into stripping trailing slashes
    // wholesale: `/dashboard` and `/dashboard/` are different resources, and
    // `URL#href` itself only adds a trailing slash to an EMPTY path, so this
    // guards against a broader (and wrong) slash-insensitive comparison.
    const liveUrl = "https://example.com/dashboard";
    render(
      <AddressBarHarness liveUrl={liveUrl} control={control} loading={false} />,
    );

    await submitAddress(user, "https://example.com/dashboard/");

    expect(control).toHaveBeenCalledExactlyOnceWith({
      kind: "navigate",
      url: "https://example.com/dashboard/",
    });
  });

  it("navigates, and does not reload, when Enter submits a different address", async () => {
    const control = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    const liveUrl = "https://example.com/";
    render(
      <AddressBarHarness liveUrl={liveUrl} control={control} loading={false} />,
    );

    await submitAddress(user, "https://other.example/page");

    expect(control).toHaveBeenCalledExactlyOnceWith({
      kind: "navigate",
      url: "https://other.example/page",
    });
  });
});

const PAGE_A = "https://example.com/a";
const PAGE_B = "https://example.com/b";
const TYPED = "https://typed.example/path";

describe("address field draft", () => {
  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ browserSearchEngine: "google" });
  });

  it("shows the typed text again when the blurred field is focused", () => {
    const control = vi.fn(() => Promise.resolve());
    render(
      <AddressBarHarness liveUrl={PAGE_A} control={control} loading={false} />,
    );
    const input = addressField();

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: TYPED } });
    fireEvent.blur(input);
    fireEvent.focus(input);

    expect(addressField().value).toBe(TYPED);
  });

  it("discards the typed text on Escape, selects the page address, and keeps the key from bubbling", () => {
    const control = vi.fn(() => Promise.resolve());
    const documentKeyDown = vi.fn();
    document.addEventListener("keydown", documentKeyDown);
    try {
      render(
        <AddressBarHarness
          liveUrl={PAGE_A}
          control={control}
          loading={false}
        />,
      );
      const input = addressField();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: TYPED } });

      const escape = createEvent.keyDown(input, { key: "Escape" });
      fireEvent(input, escape);

      expect(input.value).toBe(PAGE_A);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(PAGE_A.length);
      expect(escape.defaultPrevented).toBe(true);
      expect(documentKeyDown).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }
  });

  it("lets Escape reach a document listener when the field has no draft", () => {
    const control = vi.fn(() => Promise.resolve());
    const documentKeyDown = vi.fn();
    document.addEventListener("keydown", documentKeyDown);
    try {
      render(
        <AddressBarHarness
          liveUrl={PAGE_A}
          control={control}
          loading={false}
        />,
      );
      const input = addressField();
      fireEvent.focus(input);

      const escape = createEvent.keyDown(input, { key: "Escape" });
      fireEvent(input, escape);

      expect(escape.defaultPrevented).toBe(false);
      expect(documentKeyDown).toHaveBeenCalledOnce();
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }
  });

  it("shows a submitted address after blur until the page lands somewhere else", () => {
    const control = vi.fn(() => Promise.resolve());
    const { rerender } = render(
      <AddressBarHarness liveUrl={PAGE_A} control={control} loading={false} />,
    );
    const input = addressField();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: TYPED } });
    const form = input.closest("form");
    if (!(form instanceof HTMLFormElement)) {
      throw new Error("expected the address form");
    }
    fireEvent.submit(form);
    fireEvent.blur(input);

    expect(addressField().value).toBe(TYPED);

    rerender(
      <AddressBarHarness liveUrl={PAGE_B} control={control} loading={false} />,
    );

    expect(addressField().value).toBe(PAGE_B);
  });

  it("selects the new page address when a focused field has not been edited", () => {
    const control = vi.fn(() => Promise.resolve());
    const { rerender } = render(
      <AddressBarHarness liveUrl={PAGE_A} control={control} loading={false} />,
    );
    fireEvent.focus(addressField());

    rerender(
      <AddressBarHarness liveUrl={PAGE_B} control={control} loading={false} />,
    );

    const field = addressField();
    expect(field.value).toBe(PAGE_B);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(PAGE_B.length);
  });

  it("shows the page address when a submitted load ends without moving, and leaves the next Escape alone", () => {
    const control = vi.fn(() => Promise.resolve());
    const documentKeyDown = vi.fn();
    const { rerender } = render(
      <AddressBarHarness liveUrl={PAGE_A} loading={false} control={control} />,
    );
    const input = addressField();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: TYPED } });
    const form = input.closest("form");
    if (!(form instanceof HTMLFormElement)) {
      throw new Error("expected the address form");
    }
    fireEvent.submit(form);

    rerender(<AddressBarHarness liveUrl={PAGE_A} loading control={control} />);
    expect(addressField().value).toBe(TYPED);

    rerender(
      <AddressBarHarness liveUrl={PAGE_A} loading={false} control={control} />,
    );
    expect(addressField().value).toBe(PAGE_A);

    document.addEventListener("keydown", documentKeyDown);
    try {
      const field = addressField();
      const escape = createEvent.keyDown(field, { key: "Escape" });
      fireEvent(field, escape);
      expect(escape.defaultPrevented).toBe(false);
      expect(documentKeyDown).toHaveBeenCalledOnce();
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }
  });

  it("keeps typed text when a load finishes without the page moving", () => {
    const control = vi.fn(() => Promise.resolve());
    const { rerender } = render(
      <AddressBarHarness liveUrl={PAGE_A} loading={false} control={control} />,
    );
    const input = addressField();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: TYPED } });
    fireEvent.blur(input);

    rerender(<AddressBarHarness liveUrl={PAGE_A} loading control={control} />);
    rerender(
      <AddressBarHarness liveUrl={PAGE_A} loading={false} control={control} />,
    );

    expect(addressField().value).toBe(TYPED);
  });
});
