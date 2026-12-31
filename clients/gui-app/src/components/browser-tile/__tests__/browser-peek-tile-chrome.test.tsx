import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
  runnerOpenExternalLinkModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { buildProviderRouterSource } from "@/providers/__tests__/keybinding-router-source";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeStreamClient,
  ScreencastLineStreamClient,
  PEEK_NODE,
  clearScreencastOwner,
  agentOpenedHeldHereSessions,
  peekSessions,
  liveStream as fixtureLiveStream,
  type FakeStreamSession,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { browserTabId } from "@/lib/browser-tab-identity";
import { DEFAULT_BROWSER_TILE_URL } from "@/lib/browser-view/browser-tile-defaults";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { isMac } from "@/lib/keybindings/platform";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import {
  screencastArmedInputAttributes,
  useScreencastArmedStore,
} from "@/stores/screencast-armed-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type { SettingsSectionId } from "@/lib/settings-sections";

const toast = vi.hoisted(() => vi.fn());

// The real start page asks the host for its servers. Same boundary the
// start-page tests use, so these cases render that page instead of a stand-in.
const startPageClient = vi.hoisted(() => ({
  requestWithSignal: (method: string) => {
    if (method !== "resources.listLocalServers") {
      return Promise.reject(new Error(`unexpected method ${method}`));
    }
    return Promise.resolve({ servers: [] });
  },
  getActiveHostId: () => "host-test",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({
    requestWithSignal: startPageClient.requestWithSignal,
    request: startPageClient.requestWithSignal,
    requestWithResponseTimeout: startPageClient.requestWithSignal,
    getActiveHostId: startPageClient.getActiveHostId,
  }),
  useHostDirectoryEntryForHostId: () => ({ kind: "local" }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({ canExecute: true, hostId: "host-test" }),
}));

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));
const shell = vi.hoisted(() => ({ coarse: false }));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => shell.coarse,
  isCoarsePointer: () => shell.coarse,
}));

vi.mock("@/hooks/runner/use-open-external-link-mutation", () =>
  runnerOpenExternalLinkModule(),
);

vi.mock("sonner", () => ({
  toast,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () =>
  tabHostIdModule(),
);

vi.mock("@/hooks/host/use-host-directory-entry", () =>
  hostDirectoryEntryModule(),
);

vi.mock("@/hooks/host/use-host-stream-client-for", () =>
  hostStreamClientForModule(hookState),
);

vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);

const PEEK_OWNER_ID = [
  PEEK_NODE.hostId,
  PEEK_NODE.sessionId,
  PEEK_NODE.tabId,
  PEEK_NODE.instanceId,
].join("\u001f");

const URL_A = "https://example.com/a";
const URL_B = "https://example.com/b";
const URL_C = "https://example.com/c";
const DRAFT_URL = "https://draft.example/path";

function liveStream(): FakeStreamSession {
  return fixtureLiveStream(hookState);
}

function overlayButton(): HTMLElement {
  return screen.getByRole("button", { name: "Browser screencast controls" });
}

function addressInput(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "Browser address" });
}

function framesOfKind(
  stream: FakeStreamSession,
  kind: string,
): Array<Record<string, unknown>> {
  return stream.sentFrames.filter((frame) => frame.kind === kind);
}

function insertTextEvent(data: string): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data,
  });
}

/** Text and nav frames in the order the wire carried them. */
function textAndNavOrder(stream: FakeStreamSession): string[] {
  const marks: string[] = [];
  for (const frame of stream.sentFrames) {
    if (frame.kind === "insertText") marks.push(`text:${String(frame.text)}`);
    else if (frame.kind === "goBack") marks.push("goBack");
  }
  return marks;
}

function emitNavState(stream: FakeStreamSession, url: string): void {
  emitNavLoading(stream, url, false);
}

function emitNavLoading(
  stream: FakeStreamSession,
  url: string,
  loading: boolean,
): void {
  act(() => {
    stream.emit(
      {
        kind: "navState",
        hasBinaryPayload: false,
        url,
        canGoBack: false,
        canGoForward: false,
        loading,
      },
      null,
    );
  });
}

function imeInput(): HTMLTextAreaElement {
  const input = screen.getByRole("textbox", { name: "Browser IME input" });
  if (!(input instanceof HTMLTextAreaElement)) {
    throw new Error("expected the browser key input");
  }
  return input;
}

function submitAddress(value: string): void {
  const input = addressInput();
  fireEvent.focus(input);
  fireEvent.focusIn(input);
  fireEvent.change(input, { target: { value } });
  const form = input.closest("form");
  if (!(form instanceof HTMLFormElement)) {
    throw new Error("expected the address form");
  }
  fireEvent.submit(form);
}

function renderStartPage(): FakeStreamSession {
  renderPeekTile(
    <BrowserPeekTile
      scope={{ kind: "epic", epicId: "epic-1" }}
      visible={hookState.visible}
      onConvertToPip={() => {}}
      onRequestNewTab={null}
      onRequestCloseTab={null}
      node={{ ...PEEK_NODE, initialUrl: DEFAULT_BROWSER_TILE_URL }}
      completeMeans="ended"
    />,
  );
  return liveStream();
}

function emitUnsupported(
  stream: FakeStreamSession,
  feature: "fileUpload" | "download",
): void {
  act(() => {
    stream.emit(
      {
        kind: "unsupportedInteraction",
        hasBinaryPayload: false,
        feature,
      },
      null,
    );
  });
}

function armedTileAttributeName(): string {
  for (const name of Object.keys(
    screencastArmedInputAttributes(PEEK_OWNER_ID),
  )) {
    return name;
  }
  throw new Error("expected armed tile attribute");
}

function settingsChord(): KeyboardEventInit {
  if (isMac()) {
    return { code: "Comma", key: ",", metaKey: true, ctrlKey: false };
  }
  return { code: "Comma", key: ",", metaKey: false, ctrlKey: true };
}

function dispatchChord(target: HTMLElement, init: KeyboardEventInit): void {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  });
}

function armPeekTile(stream: FakeStreamSession): void {
  fireEvent.focus(overlayButton());
  act(() => {
    stream.emit({ kind: "armed", hasBinaryPayload: false, armEpoch: 1 }, null);
  });
}

describe("BrowserPeekTile toolbar chrome", () => {
  beforeEach(() => {
    hookState.visible = true;
    hookState.streamClient = new FakeStreamClient(true);
    toast.mockClear();
    clearScreencastOwner();
  });

  afterEach(() => {
    cleanup();
    clearScreencastOwner();
    shell.coarse = false;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("shows no Controlling chip or Release on a person's own tab, armed or not", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    const tile = screen.getByTestId(
      `browser-peek-tile-${PEEK_NODE.instanceId}`,
    );
    const ime = screen.getByRole("textbox", { name: "Browser IME input" });
    const armedAttribute = armedTileAttributeName();
    expect(ime.hasAttribute(armedAttribute)).toBe(false);
    expect(tile.hasAttribute(armedAttribute)).toBe(false);

    armPeekTile(stream);

    expect(ime.getAttribute(armedAttribute)).toBe(PEEK_OWNER_ID);
    expect(tile.hasAttribute(armedAttribute)).toBe(false);
    expect(screen.queryByText("Controlling")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Release/ })).toBeNull();
  });

  it.each([
    { shellName: "desktop", coarse: false },
    { shellName: "compact", coarse: true },
  ])(
    "shows no Controlling or Release on an agent-opened tab this viewer holds on a $shellName bar",
    ({ coarse }) => {
      shell.coarse = coarse;
      renderPeekTile(
        <BrowserSessionsContext.Provider
          value={agentOpenedHeldHereSessions(PEEK_NODE)}
        >
          <BrowserPeekTile
            scope={{ kind: "epic", epicId: "epic-1" }}
            visible={hookState.visible}
            onConvertToPip={() => {}}
            onRequestNewTab={null}
            onRequestCloseTab={null}
            node={PEEK_NODE}
            completeMeans="ended"
          />
        </BrowserSessionsContext.Provider>,
      );
      liveStream();

      expect(screen.queryByText("Controlling")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Release/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    },
  );

  it("reports the whole pane once and sends nothing when an agent holds the size and then lets go over a fixed preset", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    const setViewport = vi.fn<BrowserSessionsState["setViewport"]>();
    const reportViewport = vi.fn<BrowserSessionsState["reportViewport"]>();
    const watching = (fitOwnerId: string): BrowserSessionsState => {
      const base = peekSessions(PEEK_NODE, null);
      const item = base.items[0];
      return {
        ...base,
        supportsNativeBrowserShape: true,
        setViewport,
        reportViewport,
        items: [
          {
            ...item,
            tabs: item.tabs.map((tab) => ({ ...tab, agentDriven: true })),
          },
        ],
        viewports: {
          [PEEK_NODE.tabId]: {
            sessionId: PEEK_NODE.sessionId,
            tabId: PEEK_NODE.tabId,
            intent: { mode: "fixed", width: 800, height: 600 },
            applied: { width: 800, height: 600, dpr: 1 },
            revision: 1,
            source: "agent",
            fitOwnerId,
            touch: false,
          },
        },
      };
    };
    const tile = (sessions: BrowserSessionsState) => (
      <BrowserSessionsContext.Provider value={sessions}>
        <BrowserPeekTile
          scope={{ kind: "epic", epicId: "epic-1" }}
          visible={hookState.visible}
          onConvertToPip={() => {}}
          onRequestNewTab={null}
          onRequestCloseTab={null}
          node={PEEK_NODE}
          completeMeans="ended"
        />
      </BrowserSessionsContext.Provider>
    );
    const view = renderPeekTile(tile(watching("another-viewer")));
    liveStream();
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(reportViewport.mock.calls.map(([report]) => report)).toMatchObject([
      { claim: false, geometry: { width: 1000, height: 700 } },
    ]);

    view.rerender(
      tile(watching(JSON.stringify([browserTabId(), PEEK_NODE.instanceId]))),
    );
    await act(() => vi.advanceTimersByTimeAsync(250));

    expect(reportViewport).toHaveBeenCalledTimes(1);
    expect(setViewport).not.toHaveBeenCalled();
  });

  it("fires a bound app chord from the address field and skips it from the armed IME", () => {
    window.localStorage.clear();
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    const openSettings = vi.fn();
    setSystemTabModalApi({
      active: null,
      openSettings,
      openHistory: () => undefined,
      close: () => undefined,
      setSection: (_section: SettingsSectionId) => undefined,
      isOverlayActive: () => false,
    });
    try {
      renderPeekTile(
        <KeybindingProvider router={buildProviderRouterSource("/")}>
          <BrowserPeekTile
            scope={{ kind: "epic", epicId: "epic-1" }}
            visible={hookState.visible}
            onConvertToPip={() => {}}
            onRequestNewTab={null}
            onRequestCloseTab={null}
            node={PEEK_NODE}
            completeMeans="ended"
          />
        </KeybindingProvider>,
      );
      const stream = liveStream();
      armPeekTile(stream);
      expect(useScreencastArmedStore.getState().owners.has(PEEK_OWNER_ID)).toBe(
        true,
      );
      expect(getDefaultBindings()["app.settings.open"]).toBe("mod+,");

      const chord = settingsChord();
      dispatchChord(addressInput(), chord);
      expect(openSettings).toHaveBeenCalledTimes(1);

      dispatchChord(
        screen.getByRole("textbox", { name: "Browser IME input" }),
        chord,
      );
      expect(openSettings).toHaveBeenCalledTimes(1);
    } finally {
      setSystemTabModalApi(null);
    }
  });

  it("toasts once per unsupportedInteraction feature", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();

    emitUnsupported(stream, "fileUpload");
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenNthCalledWith(1, "File upload not supported");

    emitUnsupported(stream, "download");
    expect(toast).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenNthCalledWith(2, "Download saved on the host");
  });

  it("keeps a typed address through a focused navigation and blur, then shows the next address", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();

    emitNavState(stream, URL_A);
    expect(addressInput().value).toBe(URL_A);

    const input = addressInput();
    fireEvent.focus(input);
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: DRAFT_URL } });
    expect(addressInput().value).toBe(DRAFT_URL);

    emitNavState(stream, URL_B);
    expect(addressInput().value).toBe(DRAFT_URL);

    fireEvent.blur(addressInput());
    fireEvent.focusOut(addressInput());
    expect(addressInput().value).toBe(DRAFT_URL);

    emitNavState(stream, URL_C);
    expect(addressInput().value).toBe(URL_C);
  });

  it("auto-arms from a cold toolbar back click and sends goBack only after confirmation", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();

    act(() => {
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: URL_A,
          canGoBack: true,
          canGoForward: false,
          loading: false,
        },
        null,
      );
    });

    const back = screen.getByRole("button", { name: "Back" });
    expect((back as HTMLButtonElement).disabled).toBe(false);
    expect(framesOfKind(stream, "arm")).toEqual([]);
    expect(framesOfKind(stream, "goBack")).toEqual([]);

    fireEvent.click(back);

    expect(framesOfKind(stream, "arm")).toEqual([
      { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
    ]);
    expect(framesOfKind(stream, "goBack")).toEqual([]);

    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });

    expect(framesOfKind(stream, "goBack")).toEqual([
      {
        kind: "goBack",
        hasBinaryPayload: false,
        armEpoch: 1,
        seq: 0,
      },
    ]);
  });

  it("sends text typed before a cold toolbar back ahead of that goBack", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();

    act(() => {
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: URL_A,
          canGoBack: true,
          canGoForward: false,
          loading: false,
        },
        null,
      );
    });

    fireEvent(
      screen.getByRole("textbox", { name: "Browser IME input" }),
      insertTextEvent("x"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(textAndNavOrder(stream)).toEqual([]);

    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });

    expect(textAndNavOrder(stream)).toEqual(["text:x", "goBack"]);
  });

  it("flushes every pending cold toolbar nav after arm confirmation", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();

    act(() => {
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: URL_A,
          canGoBack: true,
          canGoForward: true,
          loading: false,
        },
        null,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(framesOfKind(stream, "arm")).toHaveLength(1);
    expect(framesOfKind(stream, "goBack")).toEqual([]);
    expect(framesOfKind(stream, "goForward")).toEqual([]);

    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });

    expect(framesOfKind(stream, "goBack")).toEqual([
      {
        kind: "goBack",
        hasBinaryPayload: false,
        armEpoch: 1,
        seq: 0,
      },
    ]);
    expect(framesOfKind(stream, "goForward")).toEqual([
      {
        kind: "goForward",
        hasBinaryPayload: false,
        armEpoch: 1,
        seq: 1,
      },
    ]);
  });

  it("drops a pending arm and cold nav when revoked before confirmation", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();

    act(() => {
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: URL_A,
          canGoBack: true,
          canGoForward: false,
          loading: false,
        },
        null,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(framesOfKind(stream, "arm")).toEqual([
      { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
    ]);

    act(() => {
      stream.emit(
        {
          kind: "revoked",
          hasBinaryPayload: false,
          armEpoch: 1,
          cause: "stolen",
        },
        null,
      );
    });

    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: 1 },
        null,
      );
    });
    expect(framesOfKind(stream, "goBack")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(framesOfKind(stream, "arm")).toEqual([
      { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
      { kind: "arm", hasBinaryPayload: false, armEpoch: 2 },
    ]);
  });

  it("holds a submitted address until a loading falling edge, including two frames in one turn", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();

    emitNavState(stream, URL_A);
    const input = addressInput();
    fireEvent.focus(input);
    fireEvent.focusIn(input);
    fireEvent.change(input, { target: { value: DRAFT_URL } });
    const form = input.closest("form");
    if (!(form instanceof HTMLFormElement)) {
      throw new Error("expected the address form");
    }
    fireEvent.submit(form);
    expect(addressInput().value).toBe(DRAFT_URL);
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Browser IME input" }),
    );

    // A url change while loading stays false is not a navigation ending.
    emitNavState(stream, URL_B);
    expect(addressInput().value).toBe(DRAFT_URL);

    // The falling edge is counted inside the session's state update, so two
    // frames applied before the next paint still end the submitted address.
    act(() => {
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: URL_B,
          canGoBack: false,
          canGoForward: false,
          loading: true,
        },
        null,
      );
      stream.emit(
        {
          kind: "navState",
          hasBinaryPayload: false,
          url: URL_B,
          canGoBack: false,
          canGoForward: false,
          loading: false,
        },
        null,
      );
    });
    expect(addressInput().value).toBe(URL_B);
  });

  it.each([
    { name: "not loading", reports: [false] },
    { name: "loading, then not", reports: [true, false] },
  ])(
    "releases an address submitted before a drop once the returned stream says the page is $name",
    ({ reports }) => {
      const stream = renderStartPage();
      emitNavState(stream, URL_A);
      submitAddress(DRAFT_URL);
      act(() => stream.emitStatus("reconnecting"));
      act(() => stream.emitStatus("open"));

      for (const loading of reports.slice(0, -1)) {
        emitNavLoading(stream, URL_B, loading);
        expect(addressInput().value).toBe(DRAFT_URL);
      }
      emitNavState(stream, URL_B);

      expect(addressInput().value).toBe(URL_B);
    },
  );

  it("keeps an address submitted while the stream is down until its own navigation ends", () => {
    const stream = renderStartPage();
    emitNavState(stream, URL_A);
    act(() => stream.emitStatus("reconnecting"));
    submitAddress(DRAFT_URL);
    act(() => stream.emitStatus("open"));

    emitNavState(stream, URL_A);
    expect(addressInput().value).toBe(DRAFT_URL);

    const arm = framesOfKind(stream, "arm").at(-1);
    if (typeof arm?.armEpoch !== "number") throw new Error("expected an arm");
    act(() => {
      stream.emit(
        { kind: "armed", hasBinaryPayload: false, armEpoch: arm.armEpoch },
        null,
      );
    });
    expect(framesOfKind(stream, "navigate")).toHaveLength(1);
    emitNavLoading(stream, DRAFT_URL, true);
    expect(addressInput().value).toBe(DRAFT_URL);
    emitNavState(stream, URL_C);

    expect(addressInput().value).toBe(URL_C);
  });

  it("focuses the page after Enter on the start page only once that navigation ends elsewhere", () => {
    const stream = renderStartPage();
    expect(imeInput().disabled).toBe(true);
    submitAddress(URL_A);
    expect(document.activeElement).not.toBe(imeInput());

    // The load has begun, so the key input is enabled, but the navigation
    // has not ended. The host then reports the start page again mid-load.
    emitNavLoading(stream, URL_A, true);
    expect(imeInput().disabled).toBe(false);
    expect(document.activeElement).not.toBe(imeInput());

    emitNavLoading(stream, DEFAULT_BROWSER_TILE_URL, true);
    expect(imeInput().disabled).toBe(true);
    expect(document.activeElement).not.toBe(imeInput());

    emitNavLoading(stream, URL_A, false);
    expect(imeInput().disabled).toBe(false);
    expect(document.activeElement).toBe(imeInput());
  });

  it("keeps the fine-pointer address Enter handoff with text-focus support", () => {
    hookState.streamClient = new ScreencastLineStreamClient(true, {
      major: 2,
      minor: 4,
    });
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    act(() => {
      stream.emit(
        { kind: "textFocusReady", hasBinaryPayload: false, supported: true },
        null,
      );
    });
    submitAddress(URL_A);
    emitNavLoading(stream, URL_A, true);
    emitNavLoading(stream, URL_A, false);

    expect(document.activeElement).toBe(imeInput());
  });

  it("drops Enter's focus request when the navigation ends on the start page", () => {
    const stream = renderStartPage();
    submitAddress(URL_A);
    expect(document.activeElement).not.toBe(imeInput());

    emitNavLoading(stream, URL_A, true);
    expect(imeInput().disabled).toBe(false);
    expect(document.activeElement).not.toBe(imeInput());
    emitNavLoading(stream, DEFAULT_BROWSER_TILE_URL, false);
    expect(imeInput().disabled).toBe(true);
    expect(document.activeElement).not.toBe(imeInput());

    // The request was dropped with that navigation, so a later load the
    // person did not start from the address bar leaves the keys alone.
    emitNavLoading(stream, URL_B, true);
    expect(imeInput().disabled).toBe(false);
    expect(document.activeElement).not.toBe(imeInput());
    emitNavLoading(stream, URL_B, false);
    expect(imeInput().disabled).toBe(false);
    expect(document.activeElement).not.toBe(imeInput());
  });

  it("drops Enter's focus request when the address field blurs before the page arrives", () => {
    const stream = renderStartPage();
    const address = addressInput();
    address.focus();
    submitAddress(URL_A);
    expect(imeInput().disabled).toBe(true);
    expect(document.activeElement).toBe(address);

    // A real control, so the assertion is that focus stayed put, not merely
    // that the key input failed to become active.
    const elsewhere = document.createElement("input");
    elsewhere.ariaLabel = "Notes";
    document.body.appendChild(elsewhere);
    try {
      elsewhere.focus();
      expect(document.activeElement).toBe(elsewhere);

      emitNavLoading(stream, URL_A, true);
      expect(imeInput().disabled).toBe(false);
      expect(document.activeElement).toBe(elsewhere);

      emitNavLoading(stream, URL_A, false);
      expect(imeInput().disabled).toBe(false);
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("keeps control after leaving the tile from the address bar", () => {
    renderPeekTile(
      <BrowserPeekTile
        scope={{ kind: "epic", epicId: "epic-1" }}
        visible={hookState.visible}
        onConvertToPip={() => {}}
        onRequestNewTab={null}
        onRequestCloseTab={null}
        node={PEEK_NODE}
        completeMeans="ended"
      />,
    );
    const stream = liveStream();
    armPeekTile(stream);
    expect(useScreencastArmedStore.getState().owners.has(PEEK_OWNER_ID)).toBe(
      true,
    );

    fireEvent.focus(addressInput());
    fireEvent.blur(addressInput(), { relatedTarget: document.body });

    // Focus is not ownership: the arm survives a click into the address bar
    // and out of the tile.
    expect(useScreencastArmedStore.getState().owners.has(PEEK_OWNER_ID)).toBe(
      true,
    );
  });
});
