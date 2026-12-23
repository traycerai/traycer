import { describe, expect, it, vi } from "vitest";
import type {
  BrowserViewNativeTabCapability,
  BrowserViewPasskeyAccount,
  BrowserViewPasskeyPickerChange,
} from "@traycer-clients/shared/platform/browser-view";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import type { BrowserViewEntry } from "../browser-view-entry";
import { BrowserViewPasskeyPickers } from "../browser-view-passkey-pickers";
import { NativeBrowserViewLifecycle } from "../native-browser-view-lifecycle";

const WINDOW = "window-1";
const ACCOUNTS: readonly BrowserViewPasskeyAccount[] = [
  { credentialId: "cred-a", name: "ada@example.test", displayName: "Ada" },
  { credentialId: "cred-b", name: null, displayName: null },
];

function createEntry(
  windowId: string,
  registrationId: string,
): BrowserViewEntry {
  const capability: BrowserViewNativeTabCapability = {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: `tab-${registrationId}`,
    registrationId,
  };
  const lifecycle = new NativeBrowserViewLifecycle();
  lifecycle.completeProvisioning(capability, null);
  lifecycle.accept();
  return {
    surface: {
      windowId,
      viewTabId: "view-tab-1",
      paneId: "pane-1",
      tileInstanceId: "tile-1",
      pageSessionId: "page-1",
    },
    surfaceBindingId: "binding-1",
    guestKey: `guest-${registrationId}`,
    identity: {
      key: capability,
      ...capability,
      lifecycleWindowId: windowId,
      ensuredOnConnectionId: null,
      lifecycle,
    },
    profile: "primary",
    partition: "persist:traycer-browser",
    webContents: new FakeWebContents(),
    listeners: {},
    desiredVisible: true,
    requestedUrl: "https://example.test/",
    currentUrl: "https://example.test/",
    currentTitle: "Example",
    status: "ready",
    statusReason: null,
    navigationAttempt: 0,
    findState: {
      appRequestId: 0,
      query: "",
      matchCase: false,
      sessionsByElectronRequestId: new Map(),
    },
    certificateError: null,
    debugSession: null,
    seedLease: null,
    agentCdpLease: null,
    annotationSession: null,
    devToolsWindow: null,
    rendererResetPending: false,
    internalNavigation: false,
    succeededByReplacement: false,
    closePromise: null,
  };
}

function setup(shown: boolean) {
  const sent: BrowserViewPasskeyPickerChange[] = [];
  const pickers = new BrowserViewPasskeyPickers(
    (windowId, channel, payload) => {
      expect(windowId).toBe(WINDOW);
      expect(channel).toBe(RunnerHostEvent.browserViewPasskeyPickerChange);
      sent.push(payload as BrowserViewPasskeyPickerChange);
      return shown;
    },
  );
  const entry = createEntry(WINDOW, "registration-1");
  const choose = vi.fn<(credentialId: string | undefined) => void>();
  const present = (): boolean =>
    pickers.present(
      entry,
      { relyingPartyId: "example.test", accounts: ACCOUNTS },
      choose,
    );
  return { pickers, entry, sent, choose, present };
}

function openedId(sent: readonly BrowserViewPasskeyPickerChange[]): string {
  const opened = sent[0];
  if (opened?.kind !== "opened") throw new Error("expected an opened picker");
  return opened.pickerId;
}

describe("BrowserViewPasskeyPickers", () => {
  it("shows the accounts in the tile's window and answers a pick once", () => {
    const { pickers, sent, choose, present } = setup(true);

    expect(present()).toBe(true);
    expect(sent[0]).toMatchObject({
      kind: "opened",
      registrationId: "registration-1",
      relyingPartyId: "example.test",
      accounts: ACCOUNTS,
    });
    const pickerId = openedId(sent);

    pickers.answer("window-2", { pickerId, credentialId: "cred-a" });
    expect(choose).not.toHaveBeenCalled();

    pickers.answer(WINDOW, { pickerId, credentialId: "cred-b" });
    pickers.answer(WINDOW, { pickerId, credentialId: "cred-a" });

    expect(choose.mock.calls).toEqual([["cred-b"]]);
    expect(sent.at(-1)).toEqual({
      kind: "closed",
      registrationId: "registration-1",
      pickerId,
    });
  });

  it("cancels on a cancel answer", () => {
    const { pickers, sent, choose, present } = setup(true);
    present();

    pickers.answer(WINDOW, { pickerId: openedId(sent), credentialId: null });

    expect(choose.mock.calls).toEqual([[undefined]]);
  });

  it("cancels, once, when the guest is closed or its page leaves", () => {
    const { pickers, entry, sent, choose, present } = setup(true);
    const webContents = entry.webContents;
    if (!(webContents instanceof FakeWebContents)) throw new Error("fake");

    present();
    webContents.emit("did-start-navigation", {}, "https://a.test/", true, true);
    webContents.emit(
      "did-start-navigation",
      {},
      "https://a.test/",
      false,
      false,
    );
    expect(choose).not.toHaveBeenCalled();
    webContents.emit(
      "did-start-navigation",
      {},
      "https://b.test/",
      false,
      true,
    );
    expect(choose.mock.calls).toEqual([[undefined]]);
    expect(sent.at(-1)?.kind).toBe("closed");
    expect(webContents.listenerCount("did-start-navigation")).toBe(0);

    choose.mockClear();
    present();
    pickers.forget(entry);
    pickers.forget(entry);
    expect(choose.mock.calls).toEqual([[undefined]]);

    choose.mockClear();
    present();
    webContents.emit("render-process-gone", {}, { reason: "crashed" });
    expect(choose.mock.calls).toEqual([[undefined]]);
  });

  it("opens nothing and leaves the request to the caller when no window shows it", () => {
    const { pickers, entry, choose, present } = setup(false);
    const webContents = entry.webContents;
    if (!(webContents instanceof FakeWebContents)) throw new Error("fake");

    expect(present()).toBe(false);

    pickers.forget(entry);
    expect(choose).not.toHaveBeenCalled();
    expect(webContents.listenerCount("did-start-navigation")).toBe(0);
  });
});
