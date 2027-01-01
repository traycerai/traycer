import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  CRASHED_PAGE_MAX_HEIGHT_PX,
  DECLINED_LINK_QUIET_MS,
  LOAD_TIMEOUT_MS,
  MAX_IN_FLIGHT_APP_REQUESTS,
  MAX_LINK_URL_CHARS,
  MAX_INBOUND_MESSAGE_BYTES,
  PAGE_HANDSHAKE_TIMEOUT_MS,
  PING_TIMEOUT_MS,
  SandboxBridgeHost,
  TEARDOWN_GRACE_MS,
  type SandboxAppRequestHandler,
  type SandboxHostContext,
  type SandboxArtifactLink,
  type SandboxScrollDirection,
  type SandboxServedPages,
  type SandboxShortcutPress,
  type SandboxSize,
  type SandboxStatus,
  type SandboxWheel,
} from "../bridge-host";

const NONCE = "nonce-1";

const HOST_CONTEXT: SandboxHostContext = {
  theme: "light",
  styles: { variables: { "--font-sans": "Figtree" } },
  displayMode: "inline",
  availableDisplayModes: ["inline"],
  platform: "desktop",
};

type Sent = Readonly<Record<string, unknown>>;

function isSent(value: unknown): value is Sent {
  return typeof value === "object" && value !== null;
}

interface Harness {
  readonly host: SandboxBridgeHost;
  readonly sent: Sent[];
  readonly statuses: SandboxStatus[];
  /** Run on every status, after it is recorded. */
  readonly statusHooks: ((status: SandboxStatus) => void)[];
  readonly onSize: Mock<(size: SandboxSize) => void>;
  readonly onOpenLink: Mock<OpenLink>;
  readonly onRequestTeardown: Mock<() => void>;
  readonly onShortcut: Mock<(press: SandboxShortcutPress) => void>;
  readonly onScrollGesture: Mock<(direction: SandboxScrollDirection) => void>;
  readonly onWheel: Mock<(wheel: SandboxWheel) => void>;
  readonly onArtifactLink: Mock<(link: SandboxArtifactLink) => void>;
  readonly onPictureInPictureEntered: Mock<() => void>;
  readonly onPictureInPictureLeft: Mock<() => void>;
  /** Everything posted with this method. */
  readonly all: (method: string) => Sent[];
  /** The response posted for a request id. */
  readonly responseTo: (id: string | number) => Sent | undefined;
}

type OpenLink = (url: string) => Promise<boolean>;

/** Every host a test made; the link limiter is app-wide, so all are disposed. */
const hosts: SandboxBridgeHost[] = [];

/** The reader confirms every link. */
const OPENS: OpenLink = () => Promise.resolve(true);

function createHarness(options: {
  readonly appRequests: SandboxAppRequestHandler | null;
  readonly openLink: OpenLink;
}): Harness {
  const sent: Sent[] = [];
  const statuses: SandboxStatus[] = [];
  const statusHooks: ((status: SandboxStatus) => void)[] = [];
  const onSize = vi.fn<(size: SandboxSize) => void>();
  const onOpenLink = vi.fn<OpenLink>(options.openLink);
  const onRequestTeardown = vi.fn<() => void>();
  const onShortcut = vi.fn<(press: SandboxShortcutPress) => void>();
  const onScrollGesture = vi.fn<(direction: SandboxScrollDirection) => void>();
  const onWheel = vi.fn<(wheel: SandboxWheel) => void>();
  const onArtifactLink = vi.fn<(link: SandboxArtifactLink) => void>();
  const onPictureInPictureEntered = vi.fn<() => void>();
  const onPictureInPictureLeft = vi.fn<() => void>();
  const host = new SandboxBridgeHost({
    document: {
      kind: "loader",
      resource: {
        html: "<p>hi</p>",
        kind: options.appRequests === null ? "page" : "app",
        networkPolicy: "https-only",
        csp: null,
        permissions: [],
        theme: {
          appliesToRoot: true,
          colorScheme: "light",
          background: null,
          variables: {},
        },
        forwardedShortcuts: [
          { code: "KeyK", ctrl: false, meta: true, alt: false, shift: false },
        ],
      },
      nonce: NONCE,
    },
    hostContext: HOST_CONTEXT,
    hostVersion: "9.9.9",
    post: (message) => {
      if (isSent(message)) sent.push(message);
    },
    events: {
      onStatus: (status) => {
        statuses.push(status);
        for (const hook of statusHooks) hook(status);
      },
      onSize,
      onOpenLink,
      onShortcut,
      onRequestTeardown,
      onScrollGesture,
      onWheel,
      onArtifactLink,
      onPictureInPictureEntered,
      onPictureInPictureLeft,
    },
    appRequests: options.appRequests,
  });
  hosts.push(host);
  return {
    host,
    sent,
    statuses,
    statusHooks,
    onSize,
    onOpenLink,
    onRequestTeardown,
    onShortcut,
    onScrollGesture,
    onWheel,
    onArtifactLink,
    onPictureInPictureEntered,
    onPictureInPictureLeft,
    all: (method) => sent.filter((message) => message.method === method),
    responseTo: (id) => sent.find((message) => message.id === id),
  };
}

function proxyReady(): Sent {
  return {
    jsonrpc: "2.0",
    method: "ui/notifications/sandbox-proxy-ready",
    params: {},
  };
}

function documentReady(nonce: string, height: number): Sent {
  return {
    jsonrpc: "2.0",
    method: "traycer/notifications/document-ready",
    params: { nonce, height },
  };
}

function request(id: number | string, method: string, params: unknown): Sent {
  return { jsonrpc: "2.0", id, method, params };
}

function notification(method: string, params: unknown): Sent {
  return { jsonrpc: "2.0", method, params };
}

/** A harness whose frame has delivered the resource and proved the nonce. */
function ready(
  appRequests: SandboxAppRequestHandler | null,
  openLink: OpenLink,
): Harness {
  const harness = createHarness({ appRequests, openLink });
  harness.host.receive(proxyReady());
  harness.host.receive(documentReady(NONCE, 120));
  return harness;
}

function errorCode(response: Sent | undefined): unknown {
  const error = response?.error;
  return isSent(error) ? error.code : undefined;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const host of hosts.splice(0)) host.dispose();
  vi.useRealTimers();
});

describe("loading handshake", () => {
  it("answers the loader's proxy-ready with the resource and the nonce", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    const message = harness
      .all("ui/notifications/sandbox-resource-ready")
      .at(0);
    expect(message?.params).toMatchObject({
      html: "<p>hi</p>",
      kind: "page",
      networkPolicy: "https-only",
      csp: null,
      nonce: NONCE,
      bootstrap: {
        theme: { colorScheme: "light" },
        forwardedShortcuts: [{ code: "KeyK", meta: true }],
      },
    });
    expect(harness.host.status).toBe("loading");
  });

  it("sends nothing and goes ready only after the right nonce", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(request(1, "ping", {}));
    expect(harness.sent).toEqual([]);
    harness.host.receive(proxyReady());
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("ready");
    expect(harness.statuses).toEqual(["ready"]);
  });

  it.each([
    ["a wrong nonce", () => documentReady("other", 120)],
    [
      "a document-ready without a nonce",
      () => notification("traycer/notifications/document-ready", {}),
    ],
  ])("disposes on %s", (_label, message) => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    harness.host.receive(message());
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["disposed", "crashed"]);
  });

  it("ignores a document-ready that arrives before the resource was delivered", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("loading");
    harness.host.receive(proxyReady());
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("ready");
  });

  it("disposes on a repeated nonce", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["ready", "disposed", "crashed"]);
  });

  it("allows two frame loads and disposes on the third", () => {
    const harness = ready(null, OPENS);
    harness.host.frameLoaded();
    harness.host.frameLoaded();
    expect(harness.host.status).toBe("ready");
    expect(harness.statuses).toEqual(["ready"]);
    harness.host.frameLoaded();
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["ready", "disposed", "crashed"]);
  });

  it("disposes when the loader comes back with a second proxy-ready", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(proxyReady());
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["ready", "disposed", "crashed"]);
    expect(harness.all("ui/notifications/sandbox-resource-ready")).toHaveLength(
      1,
    );
  });

  it("answers nothing once disposed", () => {
    const harness = ready(null, OPENS);
    harness.host.dispose();
    const before = harness.sent.length;
    harness.host.receive(request(1, "ping", {}));
    harness.host.notify("ui/notifications/tool-result", {});
    expect(harness.sent).toHaveLength(before);
  });
});

describe("page requests", () => {
  it("answers ping", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(request(7, "ping", {}));
    expect(harness.responseTo(7)?.result).toEqual({});
  });

  it("answers ui/initialize with the protocol version, host info and context", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(request(1, "ui/initialize", {}));
    expect(harness.responseTo(1)?.result).toMatchObject({
      protocolVersion: "2026-01-26",
      hostInfo: { name: "Traycer", version: "9.9.9" },
      hostCapabilities: { openLinks: {} },
      hostContext: HOST_CONTEXT,
    });
  });

  it("advertises app capabilities only to an app", () => {
    const page = ready(null, OPENS);
    page.host.receive(request(1, "ui/initialize", {}));
    expect(page.responseTo(1)?.result).toMatchObject({
      hostCapabilities: { openLinks: {} },
    });
    const pageCaps = isSent(page.responseTo(1)?.result)
      ? page.responseTo(1)?.result
      : undefined;
    expect(JSON.stringify(pageCaps)).not.toContain("serverTools");

    const app = ready(() => Promise.resolve({}), OPENS);
    app.host.receive(request(1, "ui/initialize", {}));
    expect(app.responseTo(1)?.result).toMatchObject({
      hostCapabilities: { serverTools: {}, serverResources: {}, message: {} },
    });
  });

  it("opens an http(s) link once the reader confirms, and answers success", async () => {
    const harness = ready(null, OPENS);
    harness.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/a" }),
    );
    expect(harness.onOpenLink).toHaveBeenCalledWith("https://example.com/a");
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.responseTo(1)?.result).toEqual({});
  });

  it("answers an error when the reader cancels", async () => {
    const harness = ready(null, () => Promise.resolve(false));
    harness.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/a" }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.responseTo(1)?.result).toBeUndefined();
    expect(errorCode(harness.responseTo(1))).toBe(-32000);
  });

  it("refuses a second link while the reader is deciding on the first", async () => {
    let decide: (opened: boolean) => void = () => undefined;
    const harness = ready(
      null,
      () =>
        new Promise<boolean>((resolve) => {
          decide = resolve;
        }),
    );
    harness.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/a" }),
    );
    harness.host.receive(
      request(2, "ui/open-link", { url: "https://example.com/b" }),
    );
    expect(harness.onOpenLink).toHaveBeenCalledTimes(1);
    expect(errorCode(harness.responseTo(2))).toBe(-32000);
    expect(harness.responseTo(1)).toBeUndefined();

    decide(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.responseTo(1)?.result).toEqual({});
    harness.host.receive(
      request(3, "ui/open-link", { url: "https://example.com/b" }),
    );
    expect(harness.onOpenLink).toHaveBeenCalledTimes(2);
  });

  it("asks about no link at all for 2 s after the reader declines one", async () => {
    const harness = ready(null, () => Promise.resolve(false));
    const ask = (id: number, url: string): void => {
      harness.host.receive(request(id, "ui/open-link", { url }));
    };
    ask(1, "https://example.com/a");
    await vi.advanceTimersByTimeAsync(0);
    ask(2, "https://example.com/a");
    ask(3, "https://example.com/a?n=2");
    expect(harness.onOpenLink).toHaveBeenCalledTimes(1);
    expect(errorCode(harness.responseTo(2))).toBe(-32000);
    expect(errorCode(harness.responseTo(3))).toBe(-32000);

    await vi.advanceTimersByTimeAsync(DECLINED_LINK_QUIET_MS);
    ask(4, "https://example.com/a?n=3");
    expect(harness.onOpenLink).toHaveBeenCalledTimes(2);
  });

  it("shows one confirm app-wide: another frame's link is refused meanwhile", async () => {
    let decide: (opened: boolean) => void = () => undefined;
    const first = ready(
      null,
      () =>
        new Promise<boolean>((resolve) => {
          decide = resolve;
        }),
    );
    const second = ready(null, OPENS);
    first.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/a" }),
    );
    second.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/b" }),
    );
    expect(second.onOpenLink).not.toHaveBeenCalled();
    expect(errorCode(second.responseTo(1))).toBe(-32000);

    decide(true);
    await vi.advanceTimersByTimeAsync(0);
    second.host.receive(
      request(2, "ui/open-link", { url: "https://example.com/b" }),
    );
    expect(second.onOpenLink).toHaveBeenCalledTimes(1);
  });

  it("frees the app-wide confirm when its frame is disposed", () => {
    const stuck = ready(null, () => new Promise<boolean>(() => undefined));
    const other = ready(null, OPENS);
    stuck.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/a" }),
    );
    stuck.host.dispose();
    other.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/b" }),
    );
    expect(other.onOpenLink).toHaveBeenCalledTimes(1);
  });

  it("reports disposed while it still holds the app-wide confirm slot", () => {
    const stuck = ready(null, () => new Promise<boolean>(() => undefined));
    const other = ready(null, OPENS);
    stuck.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/a" }),
    );
    // The frame tears its confirm down on "disposed"; no other confirm may
    // open before it has.
    stuck.statusHooks.push((status) => {
      if (status !== "disposed") return;
      other.host.receive(
        request(1, "ui/open-link", { url: "https://example.com/b" }),
      );
    });
    stuck.host.receive(proxyReady());
    expect(stuck.host.status).toBe("disposed");
    expect(other.onOpenLink).not.toHaveBeenCalled();
    expect(errorCode(other.responseTo(1))).toBe(-32000);
    other.host.receive(
      request(2, "ui/open-link", { url: "https://example.com/b" }),
    );
    expect(other.onOpenLink).toHaveBeenCalledTimes(1);
  });

  it("refuses a link longer than 8 KiB without asking", () => {
    const harness = ready(null, OPENS);
    const base = "https://example.com/";
    const at = (length: number): string =>
      base + "a".repeat(length - base.length);
    harness.host.receive(
      request(1, "ui/open-link", { url: at(MAX_LINK_URL_CHARS + 1) }),
    );
    expect(harness.onOpenLink).not.toHaveBeenCalled();
    expect(errorCode(harness.responseTo(1))).toBe(-32602);
    harness.host.receive(
      request(2, "ui/open-link", { url: at(MAX_LINK_URL_CHARS) }),
    );
    expect(harness.onOpenLink).toHaveBeenCalledTimes(1);
  });

  it.each(["javascript:alert(1)", "file:///etc/passwd", "not a url", 5])(
    "never forwards %s to the host",
    (url) => {
      const harness = ready(null, OPENS);
      harness.host.receive(request(1, "ui/open-link", { url }));
      expect(harness.onOpenLink).not.toHaveBeenCalled();
      expect(errorCode(harness.responseTo(1))).toBe(-32602);
    },
  );

  it("reports a finite size and null for anything else", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(
      notification("ui/notifications/size-changed", {
        width: 300,
        height: 480,
      }),
    );
    harness.host.receive(
      notification("ui/notifications/size-changed", {
        width: -1,
        height: "tall",
      }),
    );
    expect(harness.onSize.mock.calls).toEqual([
      [{ width: 300, height: 480 }],
      [{ width: null, height: null }],
    ]);
  });

  it("surfaces a page's request-teardown", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(notification("ui/notifications/request-teardown", {}));
    expect(harness.onRequestTeardown).toHaveBeenCalledTimes(1);
  });

  it("reports a shortcut press only when it matches a forwarded chord", () => {
    const harness = ready(null, OPENS);
    const press = (code: string, meta: boolean): Sent =>
      notification("traycer/notifications/shortcut", {
        key: "k",
        code,
        ctrl: false,
        meta,
        alt: false,
        shift: false,
      });
    harness.host.receive(press("KeyK", true));
    harness.host.receive(press("KeyK", false));
    harness.host.receive(press("KeyJ", true));
    expect(harness.onShortcut).toHaveBeenCalledTimes(1);
  });

  it("scales a wheel the page gave up to pixels and caps it", () => {
    const harness = ready(null, OPENS);
    const wheel = (deltaX: number, deltaY: number, deltaMode: number): Sent =>
      notification("traycer/notifications/wheel", {
        deltaX,
        deltaY,
        deltaMode,
      });
    harness.host.receive(wheel(0, 40, 0));
    harness.host.receive(wheel(2, -3, 1));
    harness.host.receive(wheel(0, 1, 2));
    harness.host.receive(wheel(0, 1e9, 0));
    // Nothing sent about the swipe: the page claims no cancel and all the room.
    const unclaimed = { cancelable: false, ownsBack: true, ownsForward: true };
    expect(harness.onWheel.mock.calls).toEqual([
      [{ deltaX: 0, deltaY: 40, ...unclaimed }],
      [{ deltaX: 32, deltaY: -48, ...unclaimed }],
      [{ deltaX: 0, deltaY: 320, ...unclaimed }],
      [{ deltaX: 0, deltaY: 4000, ...unclaimed }],
    ]);
  });

  it("relays what a page says about the swipe verbatim, and reads anything else as the safe default", () => {
    const harness = ready(null, OPENS);
    const swipeFacts = (facts: Record<string, unknown>): Sent =>
      notification("traycer/notifications/wheel", {
        deltaX: 10,
        deltaY: 0,
        deltaMode: 0,
        ...facts,
      });
    harness.host.receive(
      swipeFacts({ cancelable: true, ownsBack: false, ownsForward: false }),
    );
    harness.host.receive(
      swipeFacts({ cancelable: "yes", ownsBack: 0, ownsForward: null }),
    );
    expect(harness.onWheel.mock.calls).toEqual([
      [
        {
          deltaX: 10,
          deltaY: 0,
          cancelable: true,
          ownsBack: false,
          ownsForward: false,
        },
      ],
      [
        {
          deltaX: 10,
          deltaY: 0,
          cancelable: false,
          ownsBack: true,
          ownsForward: true,
        },
      ],
    ]);
  });

  it("drops a wheel whose payload is not two finite numbers", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(notification("traycer/notifications/wheel", null));
    harness.host.receive(
      notification("traycer/notifications/wheel", { deltaX: 0, deltaY: "9" }),
    );
    harness.host.receive(
      notification("traycer/notifications/wheel", {
        deltaX: Number.NaN,
        deltaY: 1,
      }),
    );
    expect(harness.onWheel).not.toHaveBeenCalled();
  });

  it("relays a scroll gesture only with a known direction", () => {
    const harness = ready(null, OPENS);
    const gesture = (direction: unknown): Sent =>
      notification("traycer/notifications/scroll-gesture", { direction });
    harness.host.receive(gesture("toward-end"));
    harness.host.receive(gesture("sideways"));
    harness.host.receive(gesture("away-from-end"));
    expect(harness.onScrollGesture.mock.calls).toEqual([
      ["toward-end"],
      ["away-from-end"],
    ]);
  });

  it("takes bare Escape only from the proven page while fullscreen", () => {
    const escape = (shift: boolean): Sent =>
      notification("traycer/notifications/shortcut", {
        key: "Escape",
        code: "Escape",
        ctrl: false,
        meta: false,
        alt: false,
        shift,
      });
    const fullscreen: SandboxHostContext = {
      ...HOST_CONTEXT,
      displayMode: "fullscreen",
    };

    // Before the page proves its nonce, fullscreen or not.
    const loading = createHarness({ appRequests: null, openLink: OPENS });
    loading.host.receive(proxyReady());
    loading.host.updateHostContext(fullscreen);
    loading.host.receive(escape(false));
    expect(loading.onShortcut).not.toHaveBeenCalled();

    const harness = ready(null, OPENS);
    harness.host.receive(escape(false));
    expect(harness.onShortcut).not.toHaveBeenCalled();

    harness.host.updateHostContext(fullscreen);
    harness.host.receive(escape(true));
    expect(harness.onShortcut).not.toHaveBeenCalled();
    harness.host.receive(escape(false));
    expect(harness.onShortcut).toHaveBeenCalledTimes(1);

    harness.host.updateHostContext(HOST_CONTEXT);
    harness.host.receive(escape(false));
    expect(harness.onShortcut).toHaveBeenCalledTimes(1);
  });
});

describe("app-to-page notifications", () => {
  it("holds them until the page says initialized, then sends in order", () => {
    const harness = ready(null, OPENS);
    harness.host.notify("ui/notifications/tool-input", { n: 1 });
    harness.host.notify("ui/notifications/tool-result", { n: 2 });
    expect(harness.all("ui/notifications/tool-input")).toEqual([]);
    harness.host.receive(notification("ui/notifications/initialized", {}));
    const methods = harness.sent.map((message) => message.method);
    expect(methods.slice(-2)).toEqual([
      "ui/notifications/tool-input",
      "ui/notifications/tool-result",
    ]);
    harness.host.notify("ui/notifications/tool-cancelled", {});
    expect(harness.all("ui/notifications/tool-cancelled")).toHaveLength(1);
  });

  it("does not replay the queue on a second initialized", () => {
    const harness = ready(null, OPENS);
    harness.host.notify("ui/notifications/tool-input", {});
    harness.host.receive(notification("ui/notifications/initialized", {}));
    harness.host.receive(notification("ui/notifications/initialized", {}));
    expect(harness.all("ui/notifications/tool-input")).toHaveLength(1);
  });
});

describe("html view state", () => {
  it("is never sent to an MCP App or loader-delivered page", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(notification("ui/notifications/initialized", {}));

    harness.host.setHtmlView({ enabled: true, scale: 1.5, commenting: false });

    expect(harness.all("traycer/html/view")).toEqual([]);
  });
});

describe("host context changes", () => {
  it("sends only the keys that changed", () => {
    const harness = ready(null, OPENS);
    harness.host.updateHostContext({ ...HOST_CONTEXT, theme: "dark" });
    expect(
      harness.all("ui/notifications/host-context-changed").map((m) => m.params),
    ).toEqual([{ theme: "dark" }]);
  });

  it("sends nothing when nothing changed", () => {
    const harness = ready(null, OPENS);
    harness.host.updateHostContext({
      ...HOST_CONTEXT,
      styles: { variables: { "--font-sans": "Figtree" } },
    });
    expect(harness.all("ui/notifications/host-context-changed")).toEqual([]);
  });

  it("answers a later ui/initialize with the updated context", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    harness.host.updateHostContext({ ...HOST_CONTEXT, theme: "dark" });
    expect(harness.all("ui/notifications/host-context-changed")).toEqual([]);
    harness.host.receive(documentReady(NONCE, 120));
    harness.host.receive(request(1, "ui/initialize", {}));
    expect(harness.responseTo(1)?.result).toMatchObject({
      hostContext: { theme: "dark" },
    });
    // The page's bootstrap was handed the context at mount: what changed
    // while it loaded is sent once, when it proves itself.
    expect(
      harness.all("ui/notifications/host-context-changed").map((m) => m.params),
    ).toEqual([{ theme: "dark" }]);
  });
});

describe("app requests", () => {
  it("answers -32601 to app methods for a page or wireframe", () => {
    const harness = ready(null, OPENS);
    harness.host.receive(request(1, "tools/call", { name: "x" }));
    harness.host.receive(request(2, "resources/read", { uri: "ui://x" }));
    expect(errorCode(harness.responseTo(1))).toBe(-32601);
    expect(errorCode(harness.responseTo(2))).toBe(-32601);
  });

  it("answers -32601 to an unknown method even for an app", () => {
    const handler = vi.fn(() => Promise.resolve({}));
    const harness = ready(handler, OPENS);
    harness.host.receive(request(1, "tools/explode", {}));
    expect(errorCode(harness.responseTo(1))).toBe(-32601);
    expect(handler).not.toHaveBeenCalled();
  });

  it("routes an app method to the handler and answers its result", async () => {
    const handler = vi.fn(() => Promise.resolve({ content: ["ok"] }));
    const harness = ready(handler, OPENS);
    harness.host.receive(request(1, "tools/call", { name: "x" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(handler).toHaveBeenCalledWith("tools/call", { name: "x" });
    expect(harness.responseTo(1)?.result).toEqual({ content: ["ok"] });
  });

  it("answers a rejected handler as a JSON-RPC error", async () => {
    const harness = ready(
      () => Promise.reject(new Error("tool is gone")),
      OPENS,
    );
    harness.host.receive(request(1, "tools/call", {}));
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.responseTo(1)?.error).toEqual({
      code: -32603,
      message: "tool is gone",
    });
  });

  it("refuses the 17th in-flight request and frees a slot on completion", async () => {
    const releases: (() => void)[] = [];
    const harness = ready(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve({}));
        }),
      OPENS,
    );
    for (let id = 1; id <= MAX_IN_FLIGHT_APP_REQUESTS; id += 1) {
      harness.host.receive(request(id, "tools/call", {}));
    }
    const extra = MAX_IN_FLIGHT_APP_REQUESTS + 1;
    harness.host.receive(request(extra, "tools/call", {}));
    expect(errorCode(harness.responseTo(extra))).toBe(-32000);
    expect(releases).toHaveLength(MAX_IN_FLIGHT_APP_REQUESTS);

    releases[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    harness.host.receive(request(extra + 1, "tools/call", {}));
    expect(releases).toHaveLength(MAX_IN_FLIGHT_APP_REQUESTS + 1);
    expect(harness.responseTo(extra + 1)).toBeUndefined();
  });

  it("drops an oversized message, answering a request with an error", () => {
    const handler = vi.fn(() => Promise.resolve({}));
    const harness = ready(handler, OPENS);
    const big = "x".repeat(MAX_INBOUND_MESSAGE_BYTES);
    harness.host.receive(request(1, "tools/call", { big }));
    expect(handler).not.toHaveBeenCalled();
    expect(errorCode(harness.responseTo(1))).toBe(-32602);
    const before = harness.sent.length;
    harness.host.receive(
      notification("ui/notifications/size-changed", { big }),
    );
    expect(harness.sent).toHaveLength(before);
    expect(harness.onSize).not.toHaveBeenCalled();
  });

  describe("an embedded download over the general cap", () => {
    // A 256 KiB file is ~342 KiB of base64: past the cap every other message
    // obeys, though the file itself is far under the 25 MiB the bridge allows.
    const FILE_BYTES = 256 * 1024;
    const blob = "A".repeat(Math.ceil(FILE_BYTES / 3) * 4);
    const downloadParams = {
      contents: [
        {
          type: "resource",
          resource: {
            uri: "file:///report.bin",
            mimeType: "application/octet-stream",
            blob,
          },
        },
      ],
    };

    it("reaches an app's handler as a request", async () => {
      const handler = vi.fn<SandboxAppRequestHandler>(() =>
        Promise.resolve({}),
      );
      const harness = ready(handler, OPENS);
      const message = request(1, "ui/download-file", downloadParams);
      // Over the cap every other message obeys, or this proves nothing.
      expect(
        new TextEncoder().encode(JSON.stringify(message)).byteLength,
      ).toBeGreaterThan(MAX_INBOUND_MESSAGE_BYTES);
      harness.host.receive(message);
      await vi.advanceTimersByTimeAsync(0);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toBe("ui/download-file");
      expect(harness.responseTo(1)).toMatchObject({ result: {} });
    });

    it("is itself bounded: a request past the download cap is refused and never reaches the handler", () => {
      const handler = vi.fn<SandboxAppRequestHandler>(() =>
        Promise.resolve({}),
      );
      const harness = ready(handler, OPENS);
      // The cap holds six 25 MiB files and the envelope (about 150.25 MiB of
      // JSON); a real 151 MiB string goes through the real serializer.
      const huge = "A".repeat(151 * 1024 * 1024);
      harness.host.receive(
        request(1, "ui/download-file", {
          contents: [
            {
              type: "resource",
              resource: { uri: "file:///huge.bin", blob: huge },
            },
          ],
        }),
      );
      expect(handler).not.toHaveBeenCalled();
      expect(errorCode(harness.responseTo(1))).toBe(-32602);
    });

    it("still meets the general cap on any other method", () => {
      const handler = vi.fn<SandboxAppRequestHandler>(() =>
        Promise.resolve({}),
      );
      const harness = ready(handler, OPENS);
      harness.host.receive(request(1, "tools/call", downloadParams));
      harness.host.receive(request(2, "resources/read", downloadParams));
      expect(handler).not.toHaveBeenCalled();
      expect(errorCode(harness.responseTo(1))).toBe(-32602);
      expect(errorCode(harness.responseTo(2))).toBe(-32602);
    });

    it("still meets the general cap as a notification, with no id to answer", () => {
      const handler = vi.fn<SandboxAppRequestHandler>(() =>
        Promise.resolve({}),
      );
      const harness = ready(handler, OPENS);
      const before = harness.sent.length;
      harness.host.receive(notification("ui/download-file", downloadParams));
      expect(handler).not.toHaveBeenCalled();
      expect(harness.sent).toHaveLength(before);
    });

    it("still meets the general cap on a page, which has no app requests", () => {
      const harness = ready(null, OPENS);
      harness.host.receive(request(1, "ui/download-file", downloadParams));
      expect(errorCode(harness.responseTo(1))).toBe(-32602);
    });
  });

  it("measures the cap in UTF-8 bytes, not UTF-16 units", () => {
    const handler = vi.fn(() => Promise.resolve({}));
    const harness = ready(handler, OPENS);
    const message = (text: string): Sent => request(1, "tools/call", { text });
    const bytes = (text: string): number =>
      new TextEncoder().encode(JSON.stringify(message(text))).byteLength;
    // "é" is one UTF-16 unit and two UTF-8 bytes.
    let text = "é".repeat(MAX_INBOUND_MESSAGE_BYTES / 2);
    while (bytes(text) > MAX_INBOUND_MESSAGE_BYTES) text = text.slice(1);
    expect(JSON.stringify(message(text)).length).toBeLessThan(
      MAX_INBOUND_MESSAGE_BYTES,
    );
    harness.host.receive(message(text));
    expect(handler).toHaveBeenCalledTimes(1);

    harness.host.receive(message(`${text}éé`));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(errorCode(harness.responseTo(1))).toBe(-32602);
  });

  it("refuses a payload that is not JSON and dispatches only parsed JSON", async () => {
    const handler = vi.fn<SandboxAppRequestHandler>(() => Promise.resolve({}));
    const harness = ready(handler, OPENS);
    harness.host.receive(
      request(1, "tools/call", { bytes: new ArrayBuffer(8) }),
    );
    harness.host.receive(request(2, "tools/call", { when: new Date(0) }));
    expect(handler).not.toHaveBeenCalled();
    expect(errorCode(harness.responseTo(1))).toBe(-32602);
    expect(errorCode(harness.responseTo(2))).toBe(-32602);

    const params = { name: "x", nested: { list: [1, "two"] } };
    harness.host.receive(request(3, "tools/call", params));
    await vi.advanceTimersByTimeAsync(0);
    const forwarded = handler.mock.calls[0]?.[1];
    expect(forwarded).toEqual(params);
    expect(forwarded).not.toBe(params);
  });
});

describe("crash detection", () => {
  function pingId(harness: Harness): string | number {
    const id = harness.all("ping")[0]?.id;
    if (typeof id !== "string" && typeof id !== "number") {
      throw new Error("no ping was sent");
    }
    return id;
  }

  it("pings once ready and stays ready when the page answers", () => {
    const harness = ready(null, OPENS);
    harness.host.receive({ jsonrpc: "2.0", id: pingId(harness), result: {} });
    vi.advanceTimersByTime(PING_TIMEOUT_MS * 2);
    expect(harness.host.status).toBe("ready");
  });

  it("marks the frame crashed when the ping goes unanswered for 5 s", () => {
    const harness = ready(null, OPENS);
    vi.advanceTimersByTime(PING_TIMEOUT_MS - 1);
    expect(harness.host.status).toBe("ready");
    vi.advanceTimersByTime(1);
    expect(harness.host.status).toBe("crashed");
    expect(harness.statuses).toEqual(["ready", "crashed"]);
  });

  it("marks a frame crashed at once when it errored early and rendered nothing", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    harness.host.receive(notification("traycer/notifications/early-error", {}));
    harness.host.receive(documentReady(NONCE, 0));
    expect(harness.host.status).toBe("crashed");
    expect(harness.all("ping")).toEqual([]);
  });

  it("marks a frame crashed when it errored early and drew only the body's default margins", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    harness.host.receive(notification("traycer/notifications/early-error", {}));
    harness.host.receive(documentReady(NONCE, 16));
    expect(harness.host.status).toBe("crashed");
  });

  it("trusts an early error that still drew more than empty margins", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    harness.host.receive(notification("traycer/notifications/early-error", {}));
    harness.host.receive(documentReady(NONCE, CRASHED_PAGE_MAX_HEIGHT_PX + 1));
    expect(harness.host.status).toBe("ready");
  });

  it("trusts an early error that still rendered something", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    harness.host.receive(notification("traycer/notifications/early-error", {}));
    harness.host.receive(documentReady(NONCE, 300));
    expect(harness.host.status).toBe("ready");
  });

  it("marks a frame crashed when the loader never posts document-ready", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    vi.advanceTimersByTime(LOAD_TIMEOUT_MS - 1);
    expect(harness.host.status).toBe("loading");
    vi.advanceTimersByTime(1);
    expect(harness.host.status).toBe("crashed");
    expect(harness.statuses).toEqual(["crashed"]);
  });

  it("marks a frame crashed when the loader never answers at all", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    vi.advanceTimersByTime(LOAD_TIMEOUT_MS);
    expect(harness.host.status).toBe("crashed");
  });

  it("stays crashed when document-ready comes after the watchdog", () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    harness.host.receive(proxyReady());
    vi.advanceTimersByTime(LOAD_TIMEOUT_MS);
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("crashed");
    expect(harness.statuses).toEqual(["crashed"]);
  });

  it("stops the load watchdog once ready or disposed", () => {
    const loaded = ready(null, OPENS);
    loaded.host.receive({
      jsonrpc: "2.0",
      id: pingId(loaded),
      result: {},
    });
    const disposed = createHarness({ appRequests: null, openLink: OPENS });
    disposed.host.dispose();
    vi.advanceTimersByTime(LOAD_TIMEOUT_MS * 2);
    expect(loaded.host.status).toBe("ready");
    expect(disposed.statuses).toEqual(["disposed"]);
  });

  it("does not report a crash after dispose", () => {
    const harness = ready(null, OPENS);
    harness.host.dispose();
    vi.advanceTimersByTime(PING_TIMEOUT_MS * 2);
    expect(harness.statuses).toEqual(["ready", "disposed"]);
  });
});

describe("teardown", () => {
  it("disposes once the page answers resource-teardown", async () => {
    const harness = ready(null, OPENS);
    const done = harness.host.teardown();
    const asked = harness.all("ui/resource-teardown").at(0);
    expect(asked).toBeDefined();
    if (asked === undefined || asked.id === undefined) return;
    harness.host.receive({ jsonrpc: "2.0", id: asked.id, result: {} });
    await done;
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["ready", "disposed"]);
  });

  it("disposes after the 2 s grace when the page never answers", async () => {
    const harness = ready(null, OPENS);
    let finished = false;
    void harness.host.teardown().then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(TEARDOWN_GRACE_MS - 1);
    expect(finished).toBe(false);
    expect(harness.host.status).not.toBe("disposed");
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toBe(true);
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["ready", "disposed"]);
  });

  it("disposes without asking a frame that never loaded the resource", async () => {
    const harness = createHarness({ appRequests: null, openLink: OPENS });
    await harness.host.teardown();
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["disposed"]);
    expect(harness.all("ui/resource-teardown")).toEqual([]);
  });
});

/**
 * A served document (an artifact's own page) skips the loader's two-phase
 * handshake entirely: the bridge starts at `phase: "delivered"`, so it never
 * waits for `sandbox-proxy-ready` and admits only one frame load.
 */
function createServedHarness(options: {
  readonly nonce: string;
  readonly appRequests: SandboxAppRequestHandler | null;
  readonly pages: SandboxServedPages | null;
}): Harness {
  const sent: Sent[] = [];
  const statuses: SandboxStatus[] = [];
  const statusHooks: ((status: SandboxStatus) => void)[] = [];
  const onSize = vi.fn<(size: SandboxSize) => void>();
  const onOpenLink = vi.fn<OpenLink>(OPENS);
  const onRequestTeardown = vi.fn<() => void>();
  const onShortcut = vi.fn<(press: SandboxShortcutPress) => void>();
  const onScrollGesture = vi.fn<(direction: SandboxScrollDirection) => void>();
  const onWheel = vi.fn<(wheel: SandboxWheel) => void>();
  const onArtifactLink = vi.fn<(link: SandboxArtifactLink) => void>();
  const onPictureInPictureEntered = vi.fn<() => void>();
  const onPictureInPictureLeft = vi.fn<() => void>();
  const host = new SandboxBridgeHost({
    document: {
      kind: "served",
      nonce: options.nonce,
      forwardedShortcuts: [
        { code: "KeyK", ctrl: false, meta: true, alt: false, shift: false },
      ],
      pages: options.pages,
    },
    hostContext: HOST_CONTEXT,
    hostVersion: "9.9.9",
    post: (message) => {
      if (isSent(message)) sent.push(message);
    },
    events: {
      onStatus: (status) => {
        statuses.push(status);
        for (const hook of statusHooks) hook(status);
      },
      onSize,
      onOpenLink,
      onShortcut,
      onRequestTeardown,
      onScrollGesture,
      onWheel,
      onArtifactLink,
      onPictureInPictureEntered,
      onPictureInPictureLeft,
    },
    appRequests: options.appRequests,
  });
  hosts.push(host);
  return {
    host,
    sent,
    statuses,
    statusHooks,
    onSize,
    onOpenLink,
    onRequestTeardown,
    onShortcut,
    onScrollGesture,
    onWheel,
    onArtifactLink,
    onPictureInPictureEntered,
    onPictureInPictureLeft,
    all: (method) => sent.filter((message) => message.method === method),
    responseTo: (id) => sent.find((message) => message.id === id),
  };
}

describe("served document", () => {
  it.each([
    {
      away: "off screen",
      suspend: (host: SandboxBridgeHost) => host.setWaitingOffScreen(true),
      resume: (host: SandboxBridgeHost) => host.setWaitingOffScreen(false),
    },
    {
      away: "connection away",
      suspend: (host: SandboxBridgeHost) => host.setConnectionAway(true),
      resume: (host: SandboxBridgeHost) => host.setConnectionAway(false),
    },
  ])(
    "resumes the load watchdog after more than five minutes $away",
    ({ suspend, resume }) => {
      const harness = createServedHarness({
        nonce: NONCE,
        appRequests: null,
        pages: null,
      });
      suspend(harness.host);
      vi.advanceTimersByTime(5 * 60_000 + 1);

      resume(harness.host);
      expect(harness.host.status).toBe("loading");
      vi.advanceTimersByTime(LOAD_TIMEOUT_MS - 1);
      expect(harness.host.status).toBe("loading");
      vi.advanceTimersByTime(1);
      expect(harness.host.status).toBe("crashed");
    },
  );

  it("counts overlapping pauses once and crashes after five active minutes despite repeated breaks", () => {
    const { host } = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    // Interrupt each 15 s check after 10 s, leaving 10 s of the document's
    // allowance for the last check.
    for (let i = 0; i < 29; i += 1) {
      vi.advanceTimersByTime(10_000);
      host.setConnectionAway(true);
      vi.advanceTimersByTime(1_000);
      host.setWaitingOffScreen(true);
      vi.advanceTimersByTime(1_000);
      host.setConnectionAway(false);
      vi.advanceTimersByTime(1_000);
      host.setWaitingOffScreen(false);
    }
    vi.advanceTimersByTime(9_999);
    expect(host.status).toBe("loading");
    vi.advanceTimersByTime(1);
    expect(host.status).toBe("crashed");
  });

  it("needs no proxy handshake: the right nonce alone reaches ready", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    expect(harness.host.status).toBe("loading");
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("ready");
    expect(harness.statuses).toEqual(["ready"]);
    // Nothing is ever written over the frame: there is no loader to answer.
    expect(harness.all("ui/notifications/sandbox-resource-ready")).toEqual([]);
  });

  it("ignores a proxy-ready instead of answering it: served documents never expect one", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(proxyReady());
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["disposed", "crashed"]);
    expect(harness.all("ui/notifications/sandbox-resource-ready")).toEqual([]);
  });

  it("disposes on a wrong nonce, with no proxy-ready required first", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(documentReady("other-nonce", 120));
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["disposed", "crashed"]);
  });

  it("disposes on a document-ready with no nonce at all", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(
      notification("traycer/notifications/document-ready", {}),
    );
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["disposed", "crashed"]);
  });

  it("disposes on a repeated nonce once already ready", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("ready");
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["ready", "disposed", "crashed"]);
  });

  it("allows exactly one frame load and disposes on the second", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(documentReady(NONCE, 120));
    harness.host.frameLoaded();
    expect(harness.host.status).toBe("ready");
    expect(harness.statuses).toEqual(["ready"]);
    harness.host.frameLoaded();
    expect(harness.host.status).toBe("disposed");
    expect(harness.statuses).toEqual(["ready", "disposed", "crashed"]);
  });

  it("still answers page requests once ready, exactly like a loaded document", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(documentReady(NONCE, 120));
    harness.host.receive(request(7, "ping", {}));
    expect(harness.responseTo(7)?.result).toEqual({});
  });
});

describe("served document: gated until the nonce is proven", () => {
  /**
   * A served frame runs the artifact's own (untrusted) script from its very
   * first paint, with no separate trusted-bootstrap phase the way the loader
   * has one. So every page/app side effect is held back until document-ready
   * proves the nonce - only document-ready, early-error and ping (and their
   * correlated responses) are allowed through before that.
   */
  it("drops every page/app side effect before proof, then dispatches them normally once proven", async () => {
    const handler = vi.fn<SandboxAppRequestHandler>(() =>
      Promise.resolve({ content: ["ok"] }),
    );
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: handler,
      pages: null,
    });
    const shortcutPress = (): Sent =>
      notification("traycer/notifications/shortcut", {
        key: "k",
        code: "KeyK",
        ctrl: false,
        meta: true,
        alt: false,
        shift: false,
      });

    harness.host.receive(
      request(1, "ui/open-link", { url: "https://example.com/a" }),
    );
    harness.host.receive(notification("ui/notifications/request-teardown", {}));
    harness.host.receive(shortcutPress());
    harness.host.receive(
      notification("ui/notifications/size-changed", { width: 10, height: 20 }),
    );
    harness.host.receive(
      notification("traycer/notifications/scroll-gesture", {
        direction: "toward-end",
      }),
    );
    harness.host.receive(
      notification("traycer/notifications/wheel", {
        deltaX: 0,
        deltaY: 1,
        deltaMode: 0,
      }),
    );
    harness.host.receive(request(2, "tools/call", { name: "x" }));
    harness.host.receive(notification("ui/notifications/initialized", {}));
    harness.host.notify("ui/notifications/tool-input", { n: 1 });
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.onOpenLink).not.toHaveBeenCalled();
    expect(harness.onRequestTeardown).not.toHaveBeenCalled();
    expect(harness.onShortcut).not.toHaveBeenCalled();
    expect(harness.onSize).not.toHaveBeenCalled();
    expect(harness.onScrollGesture).not.toHaveBeenCalled();
    expect(harness.onWheel).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    // Blocked, not merely unanswered-yet: no response for either request.
    expect(harness.responseTo(1)).toBeUndefined();
    expect(harness.responseTo(2)).toBeUndefined();
    // Still queued, not flushed: `initialized` pre-proof must not have landed.
    expect(harness.all("ui/notifications/tool-input")).toEqual([]);

    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("ready");

    harness.host.receive(
      request(3, "ui/open-link", { url: "https://example.com/b" }),
    );
    harness.host.receive(notification("ui/notifications/request-teardown", {}));
    harness.host.receive(shortcutPress());
    harness.host.receive(
      notification("ui/notifications/size-changed", { width: 10, height: 20 }),
    );
    harness.host.receive(
      notification("traycer/notifications/scroll-gesture", {
        direction: "toward-end",
      }),
    );
    harness.host.receive(
      notification("traycer/notifications/wheel", {
        deltaX: 0,
        deltaY: 1,
        deltaMode: 0,
      }),
    );
    harness.host.receive(request(4, "tools/call", { name: "x" }));
    harness.host.receive(notification("ui/notifications/initialized", {}));
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.onOpenLink).toHaveBeenCalledTimes(1);
    expect(harness.onRequestTeardown).toHaveBeenCalledTimes(1);
    expect(harness.onShortcut).toHaveBeenCalledTimes(1);
    expect(harness.onSize).toHaveBeenCalledTimes(1);
    expect(harness.onScrollGesture).toHaveBeenCalledTimes(1);
    expect(harness.onWheel).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(harness.all("ui/notifications/tool-input")).toHaveLength(1);
  });

  it("still answers ping before proof, with its correlated response", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(request(9, "ping", {}));
    expect(harness.responseTo(9)?.result).toEqual({});
  });

  it("still applies an early error before proof, crashing a document that then draws nothing", () => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(notification("traycer/notifications/early-error", {}));
    harness.host.receive(documentReady(NONCE, 0));
    expect(harness.host.status).toBe("crashed");
    expect(harness.all("ping")).toEqual([]);
  });
});

describe("served document: a folder of pages", () => {
  const PAGE_ORIGIN = "traycer-artifact://artifact-a1--m1";

  function pagesHarness() {
    const onNavigate = vi.fn<(path: string) => void>();
    const onPageMissing = vi.fn<() => void>();
    const onPageUnreachable = vi.fn<() => void>();
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: { treePath: "site", onNavigate, onPageMissing, onPageUnreachable },
    });
    return { harness, onNavigate, onPageMissing, onPageUnreachable };
  }

  /** A served page's ready names the page it is, as the bootstrap sends it. */
  function pageReady(path: string): Sent {
    return notification("traycer/notifications/document-ready", {
      nonce: NONCE,
      height: 120,
      url: `${PAGE_ORIGIN}/${path}`,
    });
  }

  it("takes each later load as a page that must prove itself again, in either arrival order", () => {
    const { harness, onNavigate } = pagesHarness();
    harness.host.receive(pageReady("site/index.html"));
    harness.host.frameLoaded();
    expect(harness.host.status).toBe("ready");

    // Load first: the page waits for its handshake, and its messages with it.
    harness.host.frameLoaded();
    expect(harness.host.status).toBe("loading");
    harness.host.receive(
      notification("ui/notifications/size-changed", { width: 10, height: 20 }),
    );
    expect(harness.onSize).not.toHaveBeenCalled();
    harness.host.receive(pageReady("site/about.html"));
    expect(harness.host.status).toBe("ready");

    // Ready first: the load that follows belongs to the same page.
    harness.host.receive(pageReady("docs/guide.html"));
    harness.host.frameLoaded();
    expect(harness.host.status).toBe("ready");

    // The first page's unanswered ping must not mark a later page crashed.
    expect(harness.statuses).toEqual([
      "ready",
      "loading",
      "ready",
      "loading",
      "ready",
    ]);
    expect(onNavigate.mock.calls).toEqual([
      ["index.html"],
      ["about.html"],
      ["../docs/guide.html"],
    ]);
  });

  it("reports a later load that never proves itself as a missing page, not a crash", () => {
    const { harness, onPageMissing } = pagesHarness();
    harness.host.receive(pageReady("site/index.html"));
    harness.host.frameLoaded();
    harness.host.frameLoaded();
    vi.advanceTimersByTime(PAGE_HANDSHAKE_TIMEOUT_MS - 1);
    expect(onPageMissing).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onPageMissing).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LOAD_TIMEOUT_MS);
    expect(harness.statuses).not.toContain("crashed");
  });

  it("relays the stand-in page's own report that the page is missing", () => {
    const { harness, onNavigate, onPageMissing } = pagesHarness();
    harness.host.receive(pageReady("site/gone.html"));
    harness.host.receive(
      notification("traycer/notifications/page-missing", { nonce: NONCE }),
    );
    expect(onNavigate).toHaveBeenCalledWith("gone.html");
    expect(onPageMissing).toHaveBeenCalledTimes(1);
  });

  /**
   * The unreadable stand-in is served at the page's OWN address, so its ready
   * reports that page as the one showing, exactly as a successful load would.
   * The report has to reach `onPageUnreachable` and not `onPageMissing`,
   * because the app answers the two with different sentences: this page exists
   * and is worth asking for again.
   */
  it("relays the unreadable page's report as unreachable, not as missing", () => {
    const { harness, onNavigate, onPageMissing, onPageUnreachable } =
      pagesHarness();
    harness.host.receive(pageReady("site/report.html"));
    harness.host.receive(
      notification("traycer/notifications/page-unreachable", { nonce: NONCE }),
    );
    expect(onNavigate).toHaveBeenCalledWith("report.html");
    expect(onPageUnreachable).toHaveBeenCalledTimes(1);
    expect(onPageMissing).not.toHaveBeenCalled();
  });

  it("ignores an unreachable report that does not carry the armed nonce", () => {
    const { harness, onPageUnreachable } = pagesHarness();
    harness.host.receive(pageReady("site/report.html"));
    harness.host.receive(
      notification("traycer/notifications/page-unreachable", {
        nonce: "another-document",
      }),
    );
    expect(onPageUnreachable).not.toHaveBeenCalled();
  });

  /**
   * Every artifact surface but the pages frame renders with no page navigation
   * - a canvas board, an MCP App row, a wireframe - and a stand-in there has
   * nobody to tell. It must not be left standing as a healthy load: it proves
   * its nonce and reports ready like any document, so the load watchdog that
   * used to catch an unreadable page has already been cleared by the time the
   * report arrives. A document that draws nothing is a crash, and every one of
   * those surfaces answers a crash with an affordance.
   */
  it.each([
    "traycer/notifications/page-unreachable",
    "traycer/notifications/page-missing",
  ])("crashes on a %s report that no page navigation can hear", (method) => {
    const harness = createServedHarness({
      nonce: NONCE,
      appRequests: null,
      pages: null,
    });
    harness.host.receive(documentReady(NONCE, 120));
    harness.host.frameLoaded();
    expect(harness.host.status).toBe("ready");

    harness.host.receive(notification(method, { nonce: NONCE }));

    expect(harness.host.status).toBe("crashed");
    expect(harness.statuses).toContain("crashed");
  });
});

describe("artifact links from an MCP App document", () => {
  it("drops an artifact-link report, even from the proven page with its nonce", () => {
    const harness = ready(null, OPENS);

    harness.host.receive(
      notification("traycer/notifications/artifact-link", {
        nonce: NONCE,
        href: "../sibling/index.html",
        page: "traycer-artifact://artifact-a1--m1/a/b/index.html",
      }),
    );

    expect(harness.onArtifactLink).not.toHaveBeenCalled();
  });
});

describe("picture-in-picture reports from the page", () => {
  const ENTERED = "traycer/notifications/picture-in-picture-entered";
  const LEFT = "traycer/notifications/picture-in-picture-left";

  it("relays each report from the proven page to its own event", () => {
    const harness = ready(null, OPENS);

    harness.host.receive(notification(ENTERED, { nonce: NONCE }));
    expect(harness.onPictureInPictureEntered).toHaveBeenCalledTimes(1);
    expect(harness.onPictureInPictureLeft).not.toHaveBeenCalled();

    harness.host.receive(notification(LEFT, { nonce: NONCE }));
    expect(harness.onPictureInPictureEntered).toHaveBeenCalledTimes(1);
    expect(harness.onPictureInPictureLeft).toHaveBeenCalledTimes(1);
  });

  it.each([ENTERED, LEFT])(
    "drops a %s report that does not carry the armed nonce",
    (method) => {
      const harness = ready(null, OPENS);

      harness.host.receive(notification(method, { nonce: "another-document" }));
      harness.host.receive(notification(method, {}));

      expect(harness.onPictureInPictureEntered).not.toHaveBeenCalled();
      expect(harness.onPictureInPictureLeft).not.toHaveBeenCalled();
    },
  );

  // The loader's page reaches dispatch once its resource is delivered, so the
  // relay's own phase check is what holds it back; a served page is held back
  // earlier, by the gate that admits only the proof before it.
  it.each([ENTERED, LEFT])(
    "drops a %s report that arrives before the document proved its nonce",
    (method) => {
      const loader = createHarness({ appRequests: null, openLink: OPENS });
      loader.host.receive(proxyReady());
      const served = createServedHarness({
        nonce: NONCE,
        appRequests: null,
        pages: null,
      });

      for (const harness of [loader, served]) {
        harness.host.receive(notification(method, { nonce: NONCE }));
        expect(harness.onPictureInPictureEntered).not.toHaveBeenCalled();
        expect(harness.onPictureInPictureLeft).not.toHaveBeenCalled();
      }
    },
  );

  it.each([ENTERED, LEFT])(
    "drops a %s report from a page that has crashed",
    (method) => {
      const harness = createServedHarness({
        nonce: NONCE,
        appRequests: null,
        pages: null,
      });
      harness.host.receive(documentReady(NONCE, 120));
      harness.host.frameLoaded();
      harness.host.receive(
        notification("traycer/notifications/page-unreachable", {
          nonce: NONCE,
        }),
      );
      expect(harness.host.status).toBe("crashed");

      harness.host.receive(notification(method, { nonce: NONCE }));

      expect(harness.onPictureInPictureEntered).not.toHaveBeenCalled();
      expect(harness.onPictureInPictureLeft).not.toHaveBeenCalled();
    },
  );
});
