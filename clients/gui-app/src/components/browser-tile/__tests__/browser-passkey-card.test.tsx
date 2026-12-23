import "../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent, {
  PointerEventsCheckLevel,
  type UserEvent,
} from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserPasskeyCard } from "@/components/browser-tile/browser-passkey-card";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { startPasskeyPickers } from "@/lib/browser-view/guest/passkey-pickers";
import {
  clearBrowserGuestTilePlacement,
  setBrowserGuestTilePlacement,
  startPersistentBrowserGuestHost,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";

const REGISTRATION = "reg-a";
const TILE = Symbol("tile");

describe("BrowserPasskeyCard", () => {
  let bridge: FakeBrowserViewBridge;
  let stop: () => void;
  let user: UserEvent;
  const focusPage = vi.fn<() => void>();

  beforeEach(() => {
    // jsdom has no stylesheet, so the card's pointer-events-auto class does
    // not override its overlay's inline pointer-events: none there.
    user = userEvent.setup({
      pointerEventsCheck: PointerEventsCheckLevel.Never,
    });
    focusPage.mockReset();
    bridge = new FakeBrowserViewBridge({});
    const stopHost = startPersistentBrowserGuestHost(bridge, {
      pointerDown: () => undefined,
      focus: () => undefined,
    });
    const stopPasskeys = startPasskeyPickers(bridge);
    stop = () => {
      stopPasskeys();
      stopHost();
    };
    bridge.emitGuestMountRequested({
      registrationId: REGISTRATION,
      partition: "persist:guest",
    });
    setBrowserGuestTilePlacement(TILE, {
      registrationId: REGISTRATION,
      instanceId: "tile-a",
      viewTabId: "view-a",
      viewTabKind: "epic",
      paneId: "pane-a",
      presented: true,
      viewport: null,
    });
    render(
      <BrowserPasskeyCard
        shown
        registrationId={REGISTRATION}
        focusPage={focusPage}
      />,
    );
  });

  afterEach(() => {
    cleanup();
    clearBrowserGuestTilePlacement(TILE, REGISTRATION);
    stop();
  });

  /** Focus in the guest's page, as its webview holds it. */
  function focusGuest(): void {
    const webview = document.querySelector<HTMLElement>("webview");
    if (webview === null) throw new Error("no webview");
    webview.tabIndex = 0;
    webview.focus();
  }

  function open(
    pickerId: string,
    accounts: readonly {
      credentialId: string;
      name: string | null;
      displayName: string | null;
    }[],
  ): void {
    act(() => {
      bridge.emitPasskeyPickerChange({
        kind: "opened",
        registrationId: REGISTRATION,
        pickerId,
        relyingPartyId: "example.test",
        accounts,
      });
    });
  }

  const ACCOUNTS = [
    { credentialId: "cred-a", name: "ada@example.test", displayName: "Ada" },
    { credentialId: "cred-b", name: "grace", displayName: "grace" },
    { credentialId: "cred-c", name: null, displayName: null },
  ];

  it("names the site and each account, and answers with the one picked", async () => {
    open("k1", ACCOUNTS);

    expect(screen.getByText("Choose a passkey for example.test")).toBeTruthy();
    expect(screen.getByText("ada@example.test")).toBeTruthy();
    expect(screen.getAllByText("grace")).toHaveLength(1);
    expect(screen.queryByText("cred-c")).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Ada/ }));

    expect(bridge.passkeyPickerAnswers).toEqual([
      { pickerId: "k1", credentialId: "cred-a" },
    ]);
  });

  it.each([
    {
      how: "Cancel",
      act: () => user.click(screen.getByRole("button", { name: "Cancel" })),
    },
    { how: "Escape", act: () => user.keyboard("{Escape}") },
  ])("cancels on $how", async ({ act: cancel }) => {
    focusGuest();
    open("k1", ACCOUNTS);

    await cancel();

    expect(bridge.passkeyPickerAnswers).toEqual([
      { pickerId: "k1", credentialId: null },
    ]);
  });

  it("takes the focus of someone at the page, and gives it back when the card closes", () => {
    focusGuest();
    open("k1", ACCOUNTS);
    expect(document.activeElement?.tagName).toBe("BUTTON");

    act(() => {
      bridge.emitPasskeyPickerChange({
        kind: "closed",
        registrationId: REGISTRATION,
        pickerId: "k1",
      });
    });

    expect(focusPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
});
