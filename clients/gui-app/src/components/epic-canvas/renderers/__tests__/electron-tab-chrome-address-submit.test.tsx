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
  ) => Promise<void>;
  readonly focusPage: () => void;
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
    expect(control.mock.calls).toEqual([[{ kind: "reload" }]]);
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

    expect(control.mock.calls).toEqual([[{ kind: "reload" }]]);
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
      [{ kind: "navigate", url: "https://example.com/dashboard/" }],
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
      [{ kind: "navigate", url: "https://other.example/page" }],
    ]);
    expect(focusPage).toHaveBeenCalledOnce();
    expect(control.mock.invocationCallOrder[0]).toBeLessThan(
      focusPage.mock.invocationCallOrder[0],
    );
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
 * Navigations stay in flight until the test rejects one. Main's refusal
 * arrives on this promise, after the bar has already shown the submission.
 */
function holdNavigations() {
  const rejectors: Array<(error: Error) => void> = [];
  const control = vi.fn(
    (action: BrowserViewElectronTabControlAction): Promise<void> => {
      if (action.kind !== "navigate") return Promise.resolve();
      return new Promise<void>((_resolve, reject) => {
        rejectors.push(reject);
      });
    },
  );
  return {
    control,
    rejectNavigate: async (index: number): Promise<void> => {
      if (index < 0 || index >= rejectors.length) {
        throw new Error(`expected navigate ${index} to be in flight`);
      }
      const reject = rejectors[index];
      await act(async () => {
        reject(new Error("navigation failed"));
        await Promise.resolve();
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
    expect(control.mock.calls).toEqual([[{ kind: "reload" }]]);
    expect(focusPage).not.toHaveBeenCalled();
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
    expect(control.mock.calls).toEqual([[{ kind: "goBack" }]]);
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
      result.current.navigateToUrl(TYPED);
    });

    expect(control.mock.calls).toEqual([[{ kind: "navigate", url: TYPED }]]);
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
const STAYED = "https://stayed.example/page";

describe("a navigation main refuses", () => {
  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ browserSearchEngine: "google" });
  });

  it("shows the page address once a malformed address is refused, and leaves the next Escape alone", async () => {
    const held = holdNavigations();
    const documentKeyDown = vi.fn();
    render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={held.control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    submitFormValue(MALFORMED);

    // Refused before a navigation starts, so nothing ever counts an end.
    // Until the refusal arrives the submission stays, which is the stuck bar.
    expect(addressField().value).toBe(MALFORMED);
    expect(held.control.mock.calls).toEqual([
      [{ kind: "navigate", url: MALFORMED }],
    ]);

    await held.rejectNavigate(0);
    expect(addressField().value).toBe(PAGE_A);

    document.addEventListener("keydown", documentKeyDown);
    try {
      const field = addressField();
      const escape = createEvent.keyDown(field, { key: "Escape" });
      fireEvent(field, escape);
      expect(field.value).toBe(PAGE_A);
      expect(escape.defaultPrevented).toBe(false);
      expect(documentKeyDown).toHaveBeenCalledOnce();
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

  it("shows the page address when the navigation ends and the navigate is then refused", async () => {
    const held = holdNavigations();
    const { rerender } = render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={held.control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    submitFormValue(STAYED);
    expect(addressField().value).toBe(STAYED);

    // A 204, a download, or a refused connection: the load's ready is counted,
    // and main rejects the navigate after that.
    rerender(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={held.control}
        navigationsEnded={1}
        focusPage={() => undefined}
      />,
    );
    expect(addressField().value).toBe(PAGE_A);

    await held.rejectNavigate(0);
    expect(addressField().value).toBe(PAGE_A);
  });

  it("shows the page address when the navigate is refused and the navigation then ends", async () => {
    const held = holdNavigations();
    const { rerender } = render(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={held.control}
        navigationsEnded={0}
        focusPage={() => undefined}
      />,
    );
    submitFormValue(STAYED);
    expect(addressField().value).toBe(STAYED);

    await held.rejectNavigate(0);
    expect(addressField().value).toBe(PAGE_A);

    rerender(
      <AddressBarHarness
        liveUrl={PAGE_A}
        control={held.control}
        navigationsEnded={1}
        focusPage={() => undefined}
      />,
    );
    expect(addressField().value).toBe(PAGE_A);
  });
});
