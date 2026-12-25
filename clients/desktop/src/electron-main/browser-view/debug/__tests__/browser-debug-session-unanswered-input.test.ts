import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { BrowserCdpCommand } from "@traycer/protocol/host/browser/contracts";
import {
  createHarness,
  type BrowserDebugSessionHarness,
  type FakeDebugger,
} from "./browser-debug-session-test-support";

vi.mock("../../app/logger", () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
  },
  describeLogError: (err: unknown) => String(err),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});

afterEach(() => {
  vi.useRealTimers();
});

/** A frame whose answers to the app's questions the test gives. */
class FakeFrame {
  destroyed = false;
  answersAtOnce = false;
  /** As a sandboxed embed, which runs no scripts. */
  refuses = false;
  asked = 0;
  readonly children: FakeFrame[] = [];
  private readonly open: PromiseWithResolvers<unknown>[] = [];
  private document = 1;

  get frameToken(): string {
    if (this.destroyed) throw new Error("Render frame was disposed");
    return `document-${this.document}`;
  }

  replaceDocument(): void {
    this.document += 1;
  }

  get framesInSubtree(): readonly FakeFrame[] {
    return [this, ...this.children.filter((child) => !child.destroyed)];
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  executeJavaScript(_script: string): Promise<unknown> {
    this.asked += 1;
    if (this.refuses) return Promise.reject(new Error("scripts are blocked"));
    if (this.answersAtOnce) return Promise.resolve(0);
    const reply = Promise.withResolvers<unknown>();
    this.open.push(reply);
    return reply.promise;
  }

  answer(): void {
    const reply = this.open.shift();
    if (reply === undefined) throw new Error("the frame was not asked");
    reply.resolve(0);
  }
}

interface InputCase {
  readonly name: string;
  readonly method: string;
  readonly command: BrowserCdpCommand;
}

const PRESS: InputCase = {
  name: "press",
  method: "Input.dispatchMouseEvent",
  command: {
    kind: "cdpDispatchMouseEvent",
    type: "mousePressed",
    x: 10,
    y: 20,
    button: "left",
    clickCount: 1,
    deltaX: null,
    deltaY: null,
  },
};

const KEY: InputCase = {
  name: "key",
  method: "Input.dispatchKeyEvent",
  command: {
    kind: "cdpDispatchKeyEvent",
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    text: null,
    modifiers: null,
    unmodifiedText: null,
    windowsVirtualKeyCode: 13,
    location: null,
    isKeypad: null,
    autoRepeat: null,
    commands: null,
  },
};

const TEXT: InputCase = {
  name: "text",
  method: "Input.insertText",
  command: { kind: "cdpInsertText", text: "hello" },
};

const WHEEL: InputCase = {
  name: "wheel",
  method: "Input.dispatchMouseEvent",
  command: {
    kind: "cdpDispatchMouseEvent",
    type: "mouseWheel",
    x: 10,
    y: 20,
    button: "none",
    clickCount: null,
    deltaX: 0,
    deltaY: 120,
  },
};

const INPUTS = [PRESS, KEY, TEXT, WHEEL];

interface Tab extends BrowserDebugSessionHarness {
  readonly browserDebugger: FakeDebugger;
  readonly page: FakeFrame;
  readonly embedded: FakeFrame;
  readonly sentCount: (method: string) => number;
}

interface Observed<T> {
  readonly operation: Promise<T>;
  readonly settled: Mock<() => void>;
}

/** A ready session on a tab whose page embeds one other page. */
async function readyTab(): Promise<Tab> {
  const harness = createHarness();
  const page = new FakeFrame();
  const embedded = new FakeFrame();
  page.children.push(embedded);
  Object.defineProperty(harness.webContents, "mainFrame", { value: page });
  await harness.session.acquire().ready();
  const browserDebugger = harness.webContents.debugger;
  const sentCount = (method: string): number =>
    browserDebugger.commands.filter((command) => command.method === method)
      .length;
  return { ...harness, browserDebugger, page, embedded, sentCount };
}

function observe<T>(operation: Promise<T>): Observed<T> {
  const settled = vi.fn<() => void>();
  void operation.then(settled, settled);
  return { operation, settled };
}

/** `input` as it is once it reached the debugger, which answers nothing yet. */
async function sendUnanswered(tab: Tab, input: InputCase) {
  const before = tab.sentCount(input.method);
  tab.browserDebugger.deferResponse(input.method, undefined);
  const sent = observe(tab.session.dispatch({ kind: "root" }, input.command));
  await tab.browserDebugger.until(() => tab.sentCount(input.method) > before);
  return sent;
}

/** Fires what Electron does as a frame's document is replaced. */
function navigated(tab: Tab, isMainFrame: boolean): void {
  tab.webContents.emit(
    "did-frame-navigate",
    {},
    "https://example.com/next",
    200,
    "OK",
    isMainFrame,
    1,
    1,
  );
}

function failedToLoad(tab: Tab, isMainFrame: boolean): void {
  tab.webContents.emit(
    "did-fail-provisional-load",
    {},
    -105,
    "ERR_NAME_NOT_RESOLVED",
    "https://missing.example",
    isMainFrame,
    1,
    1,
  );
}

/** Fires what Electron does as a load is cancelled and the document stays. */
function cancelledLoad(tab: Tab, isMainFrame: boolean): void {
  tab.webContents.emit(
    "did-fail-provisional-load",
    {},
    -3,
    "ERR_ABORTED",
    "https://example.com/next",
    isMainFrame,
    1,
    1,
  );
}

describe("BrowserDebugSession input that Chromium never answers", () => {
  it.each(INPUTS)(
    "settles an unanswered $name once the page's own document went, and not before",
    async (input) => {
      const tab = await readyTab();
      const { operation, settled } = await sendUnanswered(tab, input);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).not.toHaveBeenCalled();

      navigated(tab, true);
      await vi.advanceTimersByTimeAsync(50);

      expect(settled).toHaveBeenCalledTimes(1);
      await expect(operation).resolves.toEqual({
        kind: input.command.kind,
        ok: true,
      });
    },
  );

  it.each(INPUTS)(
    "settles an unanswered $name after an embedded page went, once every frame answered three times",
    async (input) => {
      const tab = await readyTab();
      const { operation, settled } = await sendUnanswered(tab, input);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).not.toHaveBeenCalled();

      navigated(tab, false);
      await vi.advanceTimersByTimeAsync(1_000);
      tab.page.answer();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).not.toHaveBeenCalled();
      expect(tab.embedded.asked).toBe(1);

      tab.embedded.answer();
      await vi.advanceTimersByTimeAsync(50);
      tab.page.answer();
      tab.embedded.answer();
      await vi.advanceTimersByTimeAsync(50);
      tab.page.answer();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).not.toHaveBeenCalled();
      tab.embedded.answer();
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toHaveBeenCalledTimes(1);
      await expect(operation).resolves.toEqual({
        kind: input.command.kind,
        ok: true,
      });
    },
  );

  it.each([
    { document: "the page's own", isMainFrame: true },
    { document: "an embedded page's", isMainFrame: false },
  ])(
    "settles when an error page takes the place of $document document",
    async ({ isMainFrame }) => {
      const tab = await readyTab();
      tab.page.answersAtOnce = true;
      tab.embedded.answersAtOnce = true;
      const { operation, settled } = await sendUnanswered(tab, PRESS);

      failedToLoad(tab, isMainFrame);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(settled).toHaveBeenCalledTimes(1);
      await expect(operation).resolves.toEqual({
        kind: PRESS.command.kind,
        ok: true,
      });
    },
  );

  it("settles when a frame is gone without any event while the command waits", async () => {
    const tab = await readyTab();
    tab.page.answersAtOnce = true;
    const { operation, settled } = await sendUnanswered(tab, KEY);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).not.toHaveBeenCalled();

    tab.embedded.destroyed = true;
    await vi.advanceTimersByTimeAsync(2_000);

    expect(settled).toHaveBeenCalledTimes(1);
    await expect(operation).resolves.toEqual({
      kind: KEY.command.kind,
      ok: true,
    });
  });

  it("settles when a frame went just before the command was sent", async () => {
    const tab = await readyTab();
    tab.page.answersAtOnce = true;
    await expect(
      tab.session.dispatch({ kind: "root" }, TEXT.command),
    ).resolves.toEqual({ kind: TEXT.command.kind, ok: true });
    tab.embedded.destroyed = true;

    const { operation, settled } = await sendUnanswered(tab, KEY);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(settled).toHaveBeenCalledTimes(1);
    await expect(operation).resolves.toEqual({
      kind: KEY.command.kind,
      ok: true,
    });
  });

  it.each([
    {
      change: "is taken away",
      apply: (frame: FakeFrame): void => {
        frame.destroyed = true;
      },
    },
    {
      change: "has its document replaced",
      apply: (frame: FakeFrame): void => {
        frame.replaceDocument();
        frame.answersAtOnce = true;
      },
    },
  ])(
    "settles when a frame that was asked and has not answered $change",
    async ({ apply }) => {
      const tab = await readyTab();
      tab.page.answersAtOnce = true;
      const { operation, settled } = await sendUnanswered(tab, KEY);
      navigated(tab, false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(tab.embedded.asked).toBe(1);
      expect(settled).not.toHaveBeenCalled();

      apply(tab.embedded);
      // Short of the 1,000 ms after which a silent frame is looked at.
      await vi.advanceTimersByTimeAsync(200);

      expect(settled).toHaveBeenCalledTimes(1);
      await expect(operation).resolves.toEqual({
        kind: KEY.command.kind,
        ok: true,
      });
    },
  );

  it("counts a frame that refuses the question as answered", async () => {
    const tab = await readyTab();
    tab.page.answersAtOnce = true;
    tab.embedded.refuses = true;
    const { operation, settled } = await sendUnanswered(tab, KEY);

    navigated(tab, false);
    await vi.advanceTimersByTimeAsync(1_200);

    expect(tab.embedded.asked).toBe(3);
    expect(settled).toHaveBeenCalledTimes(1);
    await expect(operation).resolves.toEqual({
      kind: KEY.command.kind,
      ok: true,
    });
  });

  it.each([
    { document: "the page", isMainFrame: true },
    { document: "an embedded page", isMainFrame: false },
  ])(
    "settles nothing when a load of $document is cancelled",
    async ({ isMainFrame }) => {
      const tab = await readyTab();
      tab.page.answersAtOnce = true;
      tab.embedded.answersAtOnce = true;
      const { settled } = await sendUnanswered(tab, PRESS);

      cancelledLoad(tab, isMainFrame);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).not.toHaveBeenCalled();

      navigated(tab, true);
      await vi.advanceTimersByTimeAsync(50);
      expect(settled).toHaveBeenCalledTimes(1);
    },
  );

  it("settles nothing on a change of only the part after #", async () => {
    const tab = await readyTab();
    const { settled } = await sendUnanswered(tab, PRESS);

    tab.webContents.emit(
      "did-navigate-in-page",
      {},
      "https://example.com/#section",
      true,
      1,
      1,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).not.toHaveBeenCalled();
    expect(tab.page.asked).toBe(0);

    navigated(tab, true);
    await vi.advanceTimersByTimeAsync(50);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("takes a real answer that comes while the frames are asked, and sends nothing twice", async () => {
    const tab = await readyTab();
    const { operation, settled } = await sendUnanswered(tab, TEXT);
    navigated(tab, false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tab.page.asked).toBe(1);
    expect(settled).not.toHaveBeenCalled();

    tab.browserDebugger.resolveResponse(TEXT.method, undefined, {});

    await expect(operation).resolves.toEqual({
      kind: TEXT.command.kind,
      ok: true,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tab.sentCount(TEXT.method)).toBe(1);
  });

  it("settles a mutating input command, and leaves one that is no input waiting", async () => {
    const tab = await readyTab();
    tab.browserDebugger.deferResponse("Input.insertText", undefined);
    tab.browserDebugger.deferResponse("Runtime.evaluate", undefined);
    const input = observe(
      tab.session.sendMutatingCommand(
        "Input.insertText",
        { text: "hello" },
        undefined,
      ),
    );
    const other = observe(
      tab.session.sendMutatingCommand(
        "Runtime.evaluate",
        { expression: "1" },
        undefined,
      ),
    );

    navigated(tab, true);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(input.settled).toHaveBeenCalledTimes(1);
    await expect(input.operation).resolves.toEqual({});
    expect(other.settled).not.toHaveBeenCalled();
  });

  it("leaves no timer once all is answered, and dispose takes its listeners off the tab", async () => {
    const tab = await readyTab();
    tab.page.answersAtOnce = true;
    tab.embedded.answersAtOnce = true;
    const { settled } = await sendUnanswered(tab, PRESS);
    navigated(tab, false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(tab.webContents.listenerCount("did-frame-navigate")).toBe(1);
    expect(tab.webContents.listenerCount("did-fail-provisional-load")).toBe(1);

    tab.session.dispose();

    expect(tab.webContents.listenerCount("did-frame-navigate")).toBe(0);
    expect(tab.webContents.listenerCount("did-fail-provisional-load")).toBe(0);
  });

  it("stops looking for an answer once the session is disposed, and looks for none after that", async () => {
    const tab = await readyTab();
    await sendUnanswered(tab, PRESS);
    expect(vi.getTimerCount()).toBe(1);

    tab.session.dispose();
    expect(vi.getTimerCount()).toBe(0);

    await expect(
      tab.session.dispatch({ kind: "root" }, KEY.command),
    ).resolves.toMatchObject({ ok: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.getTimerCount()).toBe(0);
  });
});
