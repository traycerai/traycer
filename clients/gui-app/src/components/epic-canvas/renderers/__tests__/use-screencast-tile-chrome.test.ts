import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { CONNECTOR_GUEST_REFUSAL } from "@traycer/protocol/host/browser/connector-guest-policy";
import type { SyntheticEvent } from "react";
import type { BrowserNavState } from "@traycer/protocol/host/browser/contracts";
import {
  useScreencastTileChrome,
  type ScreencastTileChrome,
} from "@/components/epic-canvas/renderers/use-screencast-tile-chrome";

const INITIAL_URL = "http://localhost:3000";
const URL_A = "https://example.com/a";
const URL_B = "https://example.com/b";
const DRAFT_URL = "https://draft.example/path";
const SUBMITTED_URL = "https://submitted.example/";
const toastNotice = vi.hoisted(() => vi.fn<(message: string) => void>());

vi.mock("sonner", () => ({ toast: toastNotice }));

interface ChromeHookProps {
  readonly navState: BrowserNavState;
  readonly initialUrl: string;
  readonly navigationsEnded: number;
}

interface ChromeHookView {
  readonly result: { readonly current: ScreencastTileChrome };
  readonly rerender: (props: ChromeHookProps) => void;
  readonly onNavigateUrl: Mock<(url: string) => boolean>;
  readonly onBack: Mock;
  readonly onForward: Mock;
  readonly onReload: Mock;
  readonly focusPage: Mock;
}

function idleNav(url: string): BrowserNavState {
  return {
    url,
    canGoBack: false,
    canGoForward: false,
    loading: false,
  };
}

function renderChrome(
  navState: BrowserNavState,
  initialUrl: string,
): ChromeHookView {
  return renderChromeAccepting(navState, initialUrl, true);
}

/** `acceptNavigation` is false when the tile refuses the address. */
function renderChromeAccepting(
  navState: BrowserNavState,
  initialUrl: string,
  acceptNavigation: boolean,
): ChromeHookView {
  const onNavigateUrl = vi.fn(() => acceptNavigation);
  const onBack = vi.fn();
  const onForward = vi.fn();
  const onReload = vi.fn();
  const focusPage = vi.fn();
  const view = renderHook(
    (props: ChromeHookProps) =>
      useScreencastTileChrome({
        profile: "primary",
        navState: props.navState,
        navigationsEnded: props.navigationsEnded,
        initialUrl: props.initialUrl,
        disabled: false,
        onNavigateUrl,
        onBack,
        onForward,
        onReload,
        focusPage,
      }),
    {
      initialProps: {
        navState,
        initialUrl,
        navigationsEnded: 0,
      },
    },
  );
  return { ...view, onNavigateUrl, onBack, onForward, onReload, focusPage };
}

function submitEvent(): SyntheticEvent<HTMLFormElement, SubmitEvent> {
  return {
    preventDefault: () => undefined,
  } as SyntheticEvent<HTMLFormElement, SubmitEvent>;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useScreencastTileChrome", () => {
  it("mirrors navState history flags and no-ops disabled back/forward", () => {
    const { result, rerender, onBack, onForward } = renderChrome(
      {
        url: URL_A,
        canGoBack: false,
        canGoForward: false,
        loading: false,
      },
      INITIAL_URL,
    );

    expect(result.current.controller.canGoBack).toBe(false);
    expect(result.current.controller.canGoForward).toBe(false);

    act(() => {
      result.current.controller.onBack();
      result.current.controller.onForward();
    });
    expect(onBack).not.toHaveBeenCalled();
    expect(onForward).not.toHaveBeenCalled();

    rerender({
      navState: {
        url: URL_A,
        canGoBack: true,
        canGoForward: false,
        loading: false,
      },
      initialUrl: INITIAL_URL,
      navigationsEnded: 0,
    });
    expect(result.current.controller.canGoBack).toBe(true);
    expect(result.current.controller.canGoForward).toBe(false);
    act(() => {
      result.current.controller.onBack();
      result.current.controller.onForward();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onForward).not.toHaveBeenCalled();

    rerender({
      navState: {
        url: URL_A,
        canGoBack: false,
        canGoForward: true,
        loading: false,
      },
      initialUrl: INITIAL_URL,
      navigationsEnded: 0,
    });
    expect(result.current.controller.canGoBack).toBe(false);
    expect(result.current.controller.canGoForward).toBe(true);
    act(() => {
      result.current.controller.onBack();
      result.current.controller.onForward();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onForward).toHaveBeenCalledTimes(1);
  });

  it("keeps the focused address draft across a live url change and after blur", () => {
    const { result, rerender } = renderChrome(idleNav(URL_A), INITIAL_URL);

    expect(result.current.controller.addressValue).toBe(URL_A);

    act(() => {
      result.current.onAddressFocusChange(true);
    });
    expect(result.current.controller.addressValue).toBe(URL_A);

    act(() => {
      result.current.controller.onAddressChange(DRAFT_URL);
    });
    expect(result.current.controller.addressValue).toBe(DRAFT_URL);

    rerender({
      navState: idleNav(URL_B),
      initialUrl: INITIAL_URL,
      navigationsEnded: 0,
    });
    expect(result.current.controller.url).toBe(URL_B);
    expect(result.current.controller.addressValue).toBe(DRAFT_URL);

    act(() => {
      result.current.onAddressFocusChange(false);
    });
    expect(result.current.controller.addressValue).toBe(DRAFT_URL);
  });

  it("holds a submitted address across the next navState until that navigation ends, and then focuses the page", () => {
    const { result, rerender, onNavigateUrl, focusPage } = renderChrome(
      idleNav(URL_A),
      INITIAL_URL,
    );

    act(() => {
      result.current.onAddressFocusChange(true);
      result.current.controller.onAddressChange(SUBMITTED_URL);
    });
    act(() => {
      result.current.controller.onNavigate(submitEvent());
    });
    expect(onNavigateUrl).toHaveBeenCalledWith(SUBMITTED_URL);
    expect(result.current.controller.addressValue).toBe(SUBMITTED_URL);
    expect(onNavigateUrl.mock.invocationCallOrder[0]).toBeLessThan(
      focusPage.mock.invocationCallOrder[0],
    );

    rerender({
      navState: idleNav(URL_B),
      initialUrl: INITIAL_URL,
      navigationsEnded: 0,
    });
    expect(result.current.controller.url).toBe(URL_B);
    expect(result.current.controller.addressValue).toBe(SUBMITTED_URL);

    rerender({
      navState: idleNav(URL_B),
      initialUrl: INITIAL_URL,
      navigationsEnded: 1,
    });
    expect(result.current.controller.addressValue).toBe(URL_B);
  });

  it.each(["typed", "pasted"] as const)(
    "refuses a private callback URL from the remote address bar before dispatch when %s",
    (source) => {
      const { result, onNavigateUrl, onReload, focusPage } = renderChrome(
        idleNav(URL_A),
        INITIAL_URL,
      );
      const url =
        "https://authn.dev.traycer.ai/api/connector-returns/callback/jira?code=synthetic-test";

      let accepted = true;
      act(() => {
        if (source === "typed") {
          result.current.onAddressFocusChange(true);
          result.current.controller.onAddressChange(url);
        } else {
          accepted = result.current.navigateToUrl(url);
        }
      });

      if (source === "typed") {
        expect(result.current.controller.addressValue).toBe(url);
        act(() => {
          result.current.controller.onNavigate(submitEvent());
        });
      } else {
        expect(accepted).toBe(false);
      }

      expect(onNavigateUrl).not.toHaveBeenCalled();
      expect(onReload).not.toHaveBeenCalled();
      expect(focusPage).not.toHaveBeenCalled();
      expect(result.current.controller.addressValue).toBe(URL_A);
      expect(toastNotice).toHaveBeenCalledOnce();
      expect(toastNotice).toHaveBeenCalledWith(CONNECTOR_GUEST_REFUSAL);
    },
  );

  it("exposes nav-only chrome capabilities", () => {
    const { result } = renderChrome(idleNav(URL_A), INITIAL_URL);

    expect(result.current.controller.capabilities).toEqual({
      navigate: true,
      back: true,
      forward: true,
      reload: true,
      stop: false,
      zoom: false,
      devtools: false,
      find: false,
      siteInfo: false,
      annotate: false,
    });
  });

  it("falls back to initialUrl when navState.url is empty", () => {
    const { result } = renderChrome(idleNav(""), INITIAL_URL);

    expect(result.current.controller.url).toBe(INITIAL_URL);
    expect(result.current.controller.addressValue).toBe(INITIAL_URL);
  });

  it("reloads when Enter submits the current URL, and then focuses the page", () => {
    const { result, onNavigateUrl, onReload, focusPage } = renderChrome(
      idleNav(URL_A),
      INITIAL_URL,
    );

    act(() => {
      result.current.controller.onNavigate(submitEvent());
    });

    expect(onReload).toHaveBeenCalledOnce();
    expect(onNavigateUrl).not.toHaveBeenCalled();
    expect(onReload.mock.invocationCallOrder[0]).toBeLessThan(
      focusPage.mock.invocationCallOrder[0],
    );
    expect(result.current.controller.addressValue).toBe(URL_A);
  });

  it("reloads when Enter submits a scheme-less form of the current URL", () => {
    const { result, onNavigateUrl, onReload } = renderChrome(
      idleNav(URL_A),
      INITIAL_URL,
    );

    act(() => {
      result.current.onAddressFocusChange(true);
      result.current.controller.onAddressChange("example.com/a");
    });
    act(() => {
      result.current.controller.onNavigate(submitEvent());
    });

    expect(onReload).toHaveBeenCalledOnce();
    expect(onNavigateUrl).not.toHaveBeenCalled();
  });

  it("selects the registered address field when focus is reported", () => {
    const { result } = renderChrome(idleNav(URL_A), INITIAL_URL);
    const input = document.createElement("input");
    input.value = URL_A;
    document.body.appendChild(input);

    try {
      act(() => {
        result.current.controller.setAddressInput(input);
      });
      act(() => {
        result.current.onAddressFocusChange(true);
      });

      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(URL_A.length);

      input.blur();
      input.setSelectionRange(3, 3);
      act(() => {
        result.current.onAddressFocusChange(false);
      });
      act(() => {
        result.current.controller.onAddressFocusChange(true);
      });

      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(URL_A.length);
    } finally {
      act(() => {
        result.current.controller.setAddressInput(null);
      });
      input.remove();
    }
  });

  it("does not focus the page for back, reload, or a navigation from outside the form", () => {
    const { result, onBack, onReload, onNavigateUrl, focusPage } = renderChrome(
      {
        url: URL_A,
        canGoBack: true,
        canGoForward: false,
        loading: false,
      },
      INITIAL_URL,
    );

    act(() => {
      result.current.controller.onBack();
      result.current.controller.onReload();
      result.current.navigateToUrl(SUBMITTED_URL);
    });

    expect(onBack).toHaveBeenCalledOnce();
    expect(onReload).toHaveBeenCalledOnce();
    expect(onNavigateUrl).toHaveBeenCalledWith(SUBMITTED_URL);
    expect(focusPage).not.toHaveBeenCalled();
  });

  it("keeps typed text and does not focus the page when the tile refuses the address", () => {
    const { result, onNavigateUrl, focusPage } = renderChromeAccepting(
      idleNav(URL_A),
      INITIAL_URL,
      false,
    );

    act(() => {
      result.current.onAddressFocusChange(true);
      result.current.controller.onAddressChange(DRAFT_URL);
    });
    act(() => {
      result.current.controller.onNavigate(submitEvent());
    });

    expect(onNavigateUrl).toHaveBeenCalledWith(DRAFT_URL);
    expect(result.current.controller.addressValue).toBe(DRAFT_URL);
    expect(focusPage).not.toHaveBeenCalled();
  });

  it("shows the page address when reload discards typed text", () => {
    const { result, focusPage } = renderChrome(idleNav(URL_A), INITIAL_URL);

    act(() => {
      result.current.onAddressFocusChange(true);
      result.current.controller.onAddressChange(DRAFT_URL);
    });
    act(() => {
      result.current.controller.onReload();
    });

    expect(result.current.controller.addressValue).toBe(URL_A);
    expect(focusPage).not.toHaveBeenCalled();
  });

  it("drops typed text when the page moves after back", () => {
    const { result, rerender, onBack, focusPage } = renderChrome(
      {
        url: URL_A,
        canGoBack: true,
        canGoForward: false,
        loading: false,
      },
      INITIAL_URL,
    );

    act(() => {
      result.current.onAddressFocusChange(true);
      result.current.controller.onAddressChange(DRAFT_URL);
      result.current.onAddressFocusChange(false);
    });
    act(() => {
      result.current.controller.onBack();
    });
    expect(onBack).toHaveBeenCalledOnce();
    expect(focusPage).not.toHaveBeenCalled();
    expect(result.current.controller.addressValue).toBe(DRAFT_URL);

    rerender({
      navState: idleNav(URL_B),
      initialUrl: INITIAL_URL,
      navigationsEnded: 0,
    });
    expect(result.current.controller.addressValue).toBe(URL_B);
  });
});
