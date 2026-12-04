import "../../../../../__tests__/test-browser-apis";
import type { ReactElement } from "react";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  renderHook,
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
  BrowserViewElectronTabControlOrigin,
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
  readonly navigationsEnded: number;
  readonly canGoBack?: boolean;
  readonly control: (
    action: BrowserViewElectronTabControlAction,
    origin: BrowserViewElectronTabControlOrigin,
  ) => Promise<void>;
  readonly focusPage: (from: Element, acceptance: Promise<boolean>) => void;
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
    navigationsEnded: props.navigationsEnded,
    canGoBack: props.canGoBack ?? false,
    canGoForward: false,
    zoomPercent: 100,
    onAttemptedUrl: () => undefined,
    focusPage: props.focusPage,
  });
  return (
    <TooltipProvider>
      <BrowserTileToolbar
        controller={chrome.controller}
        pictureInPicture={null}
        loading={false}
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
    const focusPage = vi.fn();
    const user = userEvent.setup();
    const liveUrl = "https://example.com/dashboard";
    render(
      <AddressBarHarness
        liveUrl={liveUrl}
        control={control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );

    await submitAddress(user, liveUrl);

    // Same address is a reload, and Enter still hands the keyboard to the page.
    // Reload discards the draft, so the field shows the page address.
    expect(control.mock.calls).toEqual([[{ kind: "reload" }, "tileChrome"]]);
    expect(focusPage).toHaveBeenCalledOnce();
    expect(control.mock.invocationCallOrder[0]).toBeLessThan(
      focusPage.mock.invocationCallOrder[0],
    );
    expect(addressField().value).toBe(liveUrl);
  });

  it("reloads when Enter submits a bare host that canonicalizes to the current root URL", async () => {
    const control = vi.fn(() => Promise.resolve());
    const focusPage = vi.fn();
    const user = userEvent.setup();
    // The live URL is already in its canonical `URL#href` form (trailing
    // slash on an empty path); typing the bare host with no scheme produces
    // `https://example.com` (no trailing slash) before canonicalization, so
    // this only reloads if the comparison runs both sides through
    // `parseHttpUrl(...).href` rather than comparing literal strings.
    const liveUrl = "https://example.com/";
    render(
      <AddressBarHarness
        liveUrl={liveUrl}
        control={control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );

    await submitAddress(user, "example.com");

    expect(control.mock.calls).toEqual([[{ kind: "reload" }, "tileChrome"]]);
    expect(focusPage).toHaveBeenCalledOnce();
    expect(control.mock.invocationCallOrder[0]).toBeLessThan(
      focusPage.mock.invocationCallOrder[0],
    );
  });

  it("navigates, rather than reloads, when the submitted address differs from the current one only by a trailing slash on a non-root path", async () => {
    const control = vi.fn(() => Promise.resolve());
    const focusPage = vi.fn();
    const user = userEvent.setup();
    // Canonicalization must not overreach into stripping trailing slashes
    // wholesale: `/dashboard` and `/dashboard/` are different resources, and
    // `URL#href` itself only adds a trailing slash to an EMPTY path, so this
    // guards against a broader (and wrong) slash-insensitive comparison.
    const liveUrl = "https://example.com/dashboard";
    render(
      <AddressBarHarness
        liveUrl={liveUrl}
        control={control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );

    await submitAddress(user, "https://example.com/dashboard/");

    expect(control.mock.calls).toEqual([
      [
        { kind: "navigate", url: "https://example.com/dashboard/" },
        "tileChrome",
      ],
    ]);
    expect(focusPage).toHaveBeenCalledOnce();
    expect(control.mock.invocationCallOrder[0]).toBeLessThan(
      focusPage.mock.invocationCallOrder[0],
    );
  });

  it("navigates, and does not reload, when Enter submits a different address", async () => {
    const control = vi.fn(() => Promise.resolve());
    const focusPage = vi.fn();
    const user = userEvent.setup();
    const liveUrl = "https://example.com/";
    render(
      <AddressBarHarness
        liveUrl={liveUrl}
        control={control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );

    await submitAddress(user, "https://other.example/page");

    expect(control.mock.calls).toEqual([
      [{ kind: "navigate", url: "https://other.example/page" }, "tileChrome"],
    ]);
    expect(focusPage).toHaveBeenCalledOnce();
    expect(control.mock.invocationCallOrder[0]).toBeLessThan(
      focusPage.mock.invocationCallOrder[0],
    );
  });

  it("passes the unresolved acceptance to the focus consumer synchronously", async () => {
    const held = holdNavigations();
    const focusPage = vi.fn(
      (_from: Element, _acceptance: Promise<boolean>) => undefined,
    );
    render(
      <AddressBarHarness
        liveUrl="https://example.com/"
        control={held.control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );
    addressField().focus();
    submitFormValue("https://other.example/page");

    // The tile owns the pending handoff and waits for this acceptance promise.
    expect(held.control.mock.calls).toEqual([
      [{ kind: "navigate", url: "https://other.example/page" }, "tileChrome"],
    ]);
    expect(focusPage).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(addressField());
    expect(focusPage.mock.calls[0]?.[0]).toBe(addressField());
    const acceptance = focusPage.mock.calls[0]?.[1];
    expect(acceptance).toBeInstanceOf(Promise);
    let accepted: boolean | undefined;
    void acceptance.then((value) => {
      accepted = value;
    });
    expect(accepted).toBeUndefined();
    expect(held.control.mock.invocationCallOrder[0]).toBeLessThan(
      focusPage.mock.invocationCallOrder[0],
    );
    await held.acceptNavigate(0);
    expect(await acceptance).toBe(true);
    expect(accepted).toBe(true);
  });

  it("does not deliver focus after navigation refusal", async () => {
    const held = holdNavigations();
    const focusPage = vi.fn(
      (_from: Element, _acceptance: Promise<boolean>) => undefined,
    );
    render(
      <AddressBarHarness
        liveUrl="https://example.com/"
        control={held.control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );
    addressField().focus();
    submitFormValue("https://other.example/page");

    expect(focusPage).toHaveBeenCalledOnce();
    const acceptance = focusPage.mock.calls[0]?.[1];
    expect(acceptance).toBeInstanceOf(Promise);
    await held.rejectNavigate(0);
    expect(await acceptance).toBe(false);
    expect(document.activeElement).toBe(addressField());
  });
});

const PAGE_A = "https://example.com/a";
const PAGE_B = "https://example.com/b";
const TYPED = "https://typed.example/path";

/** Types an address other than the page's and submits the form. */
function submitTypedAddress(): void {
  submitFormValue(TYPED);
}

/** Replaces the field and submits, the way Enter does. */
function submitFormValue(value: string): void {
  const input = addressField();
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  const form = input.closest("form");
  if (!(form instanceof HTMLFormElement)) {
    throw new Error("expected the address form");
  }
  fireEvent.submit(form);
}

/**
 * Navigations stay in flight until the test accepts or refuses one.
 * Accepting flushes the two microtasks between the control settling and
 * the bar calling focusPage, which runs only after navigateToUrl resolves.
 */
function holdNavigations() {
  const settlers: Array<{
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
  }> = [];
  const control = vi.fn(
    (action: BrowserViewElectronTabControlAction): Promise<void> => {
      if (action.kind !== "navigate") return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        settlers.push({ resolve, reject });
      });
    },
  );
  const settlerAt = (index: number) => {
    if (index < 0 || index >= settlers.length) {
      throw new Error(`expected navigate ${index} to be in flight`);
    }
    return settlers[index];
  };
  const flushSettled = async (settle: () => void): Promise<void> => {
    await act(async () => {
      settle();
      // The refusal (or the true result) is one microtask; the bar's
      // focusPage decision is the microtask after that.
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  return {
    control,
    rejectNavigate: (index: number): Promise<void> => {
      const reject = settlerAt(index).reject;
      return flushSettled(() => {
        reject(new Error("navigation failed"));
      });
    },
    acceptNavigate: (index: number): Promise<void> => {
      const resolve = settlerAt(index).resolve;
      return flushSettled(() => {
        resolve();
      });
    },
  };
}

describe("address field draft", () => {
  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ browserSearchEngine: "google" });
  });

  it("shows the typed text again when the blurred field is focused", () => {
    const control = vi.fn(() => Promise.resolve());
    render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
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
          navigationsEnded={0}
          focusPage={() => undefined}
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
          navigationsEnded={0}
          focusPage={() => undefined}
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

  it("holds a submitted address through blur and a url change until that navigation ends", () => {
    const control = vi.fn(() => Promise.resolve());
    const { rerender } = render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    submitTypedAddress();
    expect(addressField().value).toBe(TYPED);

    fireEvent.blur(addressField());
    expect(addressField().value).toBe(TYPED);

    rerender(
      <AddressBarHarness
        liveUrl={PAGE_B}
        control={control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    expect(addressField().value).toBe(TYPED);

    rerender(
      <AddressBarHarness
        liveUrl={PAGE_B}
        control={control}
        navigationsEnded={1}
        focusPage={() => undefined}
      />,
    );
    expect(addressField().value).toBe(PAGE_B);
  });

  it("shows the page address when a submitted navigation ends where it started, and leaves the next Escape alone", () => {
    const control = vi.fn(() => Promise.resolve());
    const documentKeyDown = vi.fn();
    const { rerender } = render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    submitTypedAddress();
    fireEvent.blur(addressField());
    expect(addressField().value).toBe(TYPED);

    // The page never moved (a 204). The count, not a new url, ends the draft.
    rerender(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={control}
        navigationsEnded={1}
        focusPage={() => undefined}
      />,
    );
    expect(addressField().value).toBe(PAGE_A);

    document.addEventListener("keydown", documentKeyDown);
    try {
      const field = addressField();
      fireEvent.focus(field);
      const escape = createEvent.keyDown(field, { key: "Escape" });
      fireEvent(field, escape);
      expect(escape.defaultPrevented).toBe(false);
      expect(documentKeyDown).toHaveBeenCalledOnce();
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }
  });

  it("shows the page address when Reload discards typed text", () => {
    const control = vi.fn(() => Promise.resolve());
    const focusPage = vi.fn();
    render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );
    const input = addressField();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: TYPED } });

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    expect(addressField().value).toBe(PAGE_A);
    expect(control.mock.calls).toEqual([[{ kind: "reload" }, "tileChrome"]]);
  });

  it("drops typed text when the page moves after Back", () => {
    const control = vi.fn(() => Promise.resolve());
    const focusPage = vi.fn();
    const { rerender } = render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={control}
        navigationsEnded={0}
        canGoBack
        focusPage={focusPage}
      />,
    );
    const input = addressField();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: TYPED } });
    fireEvent.blur(input);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    // Back itself does not discard the draft. The page moving does.
    expect(addressField().value).toBe(TYPED);
    expect(control.mock.calls).toEqual([[{ kind: "goBack" }, "tileChrome"]]);
    expect(focusPage).not.toHaveBeenCalled();

    rerender(
      <AddressBarHarness
        liveUrl={PAGE_B}
        control={control}
        navigationsEnded={0}
        canGoBack
        focusPage={focusPage}
      />,
    );
    expect(addressField().value).toBe(PAGE_B);
    expect(focusPage).not.toHaveBeenCalled();
  });

  it("navigates without focusing the page when navigateToUrl is called from outside the form", () => {
    const control = vi.fn(() => Promise.resolve());
    const focusPage = vi.fn();
    const { result } = renderHook(() =>
      useElectronTabChrome({
        profile: "primary",
        control,
        surfaceServices: null,
        tileKey: TILE_KEY,
        initialUrl: PAGE_A,
        capabilities: PRIMARY_TILE_CHROME_CAPABILITIES,
        annotation: null,
        statusUrl: PAGE_A,
        navigationsEnded: 0,
        canGoBack: false,
        canGoForward: false,
        zoomPercent: 100,
        onAttemptedUrl: () => undefined,
        focusPage,
      }),
    );

    act(() => {
      void result.current.navigateToUrl(TYPED);
    });

    expect(control.mock.calls).toEqual([
      [{ kind: "navigate", url: TYPED }, "tileChrome"],
    ]);
    expect(focusPage).not.toHaveBeenCalled();
    expect(result.current.controller.addressValue).toBe(TYPED);
  });

  it("selects the new page address when a focused field has not been edited", () => {
    const control = vi.fn(() => Promise.resolve());
    const { rerender } = render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    fireEvent.focus(addressField());

    rerender(
      <AddressBarHarness
        liveUrl={PAGE_B}
        control={control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );

    const field = addressField();
    expect(field.value).toBe(PAGE_B);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(PAGE_B.length);
  });
});

const MALFORMED = "https://[";
const KEPT = "https://kept.example/notes";
const OLDER = "https://older.example/x";
const NEWER = "https://newer.example/y";

describe("a navigation main refuses", () => {
  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ browserSearchEngine: "google" });
  });

  it("keeps a refused address as typed text, with the caret in the field, until Escape", async () => {
    const held = holdNavigations();
    const focusPage = vi.fn(
      (_from: Element, _acceptance: Promise<boolean>) => undefined,
    );
    const documentKeyDown = vi.fn();
    const { rerender } = render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={held.control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );
    const input = addressField();
    input.focus();
    submitFormValue(MALFORMED);

    expect(addressField().value).toBe(MALFORMED);
    expect(held.control.mock.calls).toEqual([
      [{ kind: "navigate", url: MALFORMED }, "tileChrome"],
    ]);

    await held.rejectNavigate(0);

    // Main refused it before loading anything, so it stays as typed and the
    // caret is not handed to the page.
    const refused = addressField();
    expect(refused.value).toBe(MALFORMED);
    expect(document.activeElement).toBe(refused);
    expect(focusPage).toHaveBeenCalledOnce();
    const acceptance = focusPage.mock.calls[0]?.[1];
    expect(acceptance).toBeInstanceOf(Promise);
    expect(await acceptance).toBe(false);

    rerender(
      <AddressBarHarness
        liveUrl={PAGE_B}
        control={held.control}
        navigationsEnded={0}
        focusPage={focusPage}
      />,
    );
    const duringChange = addressField();
    expect(duringChange.value).toBe(MALFORMED);
    expect(document.activeElement).toBe(duringChange);

    document.addEventListener("keydown", documentKeyDown);
    try {
      const field = addressField();
      const escape = createEvent.keyDown(field, { key: "Escape" });
      fireEvent(field, escape);
      expect(field.value).toBe(PAGE_B);
      expect(field.selectionStart).toBe(0);
      expect(field.selectionEnd).toBe(PAGE_B.length);
      expect(escape.defaultPrevented).toBe(true);
      expect(documentKeyDown).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }
  });

  it("keeps text typed after the submit when that navigation is refused", async () => {
    const held = holdNavigations();
    render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={held.control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    submitFormValue(MALFORMED);
    expect(addressField().value).toBe(MALFORMED);

    fireEvent.change(addressField(), { target: { value: KEPT } });
    expect(addressField().value).toBe(KEPT);

    await held.rejectNavigate(0);
    expect(addressField().value).toBe(KEPT);
  });

  it("keeps the newer submission when an older navigation is refused", async () => {
    const held = holdNavigations();
    render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={held.control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    submitFormValue(OLDER);
    expect(addressField().value).toBe(OLDER);
    submitFormValue(NEWER);
    expect(addressField().value).toBe(NEWER);

    await held.rejectNavigate(0);
    expect(addressField().value).toBe(NEWER);
  });
});
