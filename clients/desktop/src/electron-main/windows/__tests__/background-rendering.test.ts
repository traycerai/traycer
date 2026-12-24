import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import {
  holdBackgroundRendering,
  installBackgroundRenderingReset,
  isBackgroundRenderingRequired,
  registerBackgroundRenderingIpc,
  type BackgroundRenderingTarget,
  type BackgroundRenderingWindow,
} from "../background-rendering";
import { PageWithHosts } from "./page-with-hosts";

/**
 * A WebContents that models Electron's real throttling state: one boolean,
 * `true` by default, that `get` and `set` share. `setCalls` counts every call
 * that reaches Electron, because one that turns throttling off shows a hidden
 * page.
 */
class FakeWebContents
  extends EventEmitter
  implements BackgroundRenderingWindow
{
  throttling = true;
  setCalls = 0;

  isDestroyed(): boolean {
    return false;
  }

  getBackgroundThrottling(): boolean {
    return this.throttling;
  }

  setBackgroundThrottling(allowed: boolean): void {
    this.setCalls += 1;
    this.throttling = allowed;
  }

  emitLoadFailure(isMainFrame: boolean): void {
    this.emit(
      "did-fail-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "https://example.test/",
      isMainFrame,
    );
  }
}

/**
 * The renderer's demand as main receives it: through the handler
 * `registerBackgroundRenderingIpc` registers, with the asking window's
 * WebContents as `event.sender`.
 */
function rendererDemand(): (
  target: BackgroundRenderingTarget,
  required: boolean,
) => void {
  let registered:
    | ((
        event: { readonly sender: BackgroundRenderingTarget },
        ...args: unknown[]
      ) => unknown)
    | null = null;
  registerBackgroundRenderingIpc({
    handleInvoke: (channel, handler) => {
      expect(channel).toBe(RunnerHostInvoke.backgroundRenderingSet);
      registered = handler;
    },
  });
  return (target, required) => {
    if (registered === null) throw new Error("no handler registered");
    registered({ sender: target }, required);
  };
}

describe("registerBackgroundRenderingIpc", () => {
  it("makes no Electron call when throttling already has the requested value", () => {
    const target = new FakeWebContents();
    const demand = rendererDemand();

    // Throttled already: releasing a demand that was never made is a no-op.
    demand(target, false);
    expect(target.setCalls).toBe(0);

    demand(target, true);
    expect(target.throttling).toBe(false);
    expect(target.setCalls).toBe(1);

    // The same demand again changes nothing, so it must not reach Electron.
    demand(target, true);
    expect(target.setCalls).toBe(1);

    demand(target, false);
    expect(target.throttling).toBe(true);
    expect(target.setCalls).toBe(2);
  });
});

describe("installBackgroundRenderingReset", () => {
  it.each<[string, (target: FakeWebContents) => void]>([
    ["did-navigate", (target) => target.emit("did-navigate")],
    ["did-fail-load", (target) => target.emitLoadFailure(true)],
    ["render-process-gone", (target) => target.emit("render-process-gone")],
  ])(
    "restores throttling on %s while a demand is outstanding",
    (_event, emit) => {
      const target = new FakeWebContents();
      installBackgroundRenderingReset(target);
      rendererDemand()(target, true);
      expect(target.throttling).toBe(false);

      emit(target);

      expect(target.throttling).toBe(true);
      expect(target.setCalls).toBe(2);
    },
  );

  it("makes no Electron call when the process dies with no demand outstanding", () => {
    const target = new FakeWebContents();
    installBackgroundRenderingReset(target);

    target.emit("render-process-gone");

    expect(target.setCalls).toBe(0);
  });

  it("leaves a demand alone when a SUBFRAME fails to load", () => {
    const target = new FakeWebContents();
    installBackgroundRenderingReset(target);
    rendererDemand()(target, true);

    target.emitLoadFailure(false);

    expect(target.throttling).toBe(false);
    expect(target.setCalls).toBe(1);
  });
});

describe("holdBackgroundRendering", () => {
  it("keeps the window drawing while held, whatever the renderer releases", () => {
    const target = new FakeWebContents();
    const demand = rendererDemand();
    demand(target, true);

    const hold = holdBackgroundRendering(target);
    // The renderer's last video-plane entry goes: its release must not hand
    // throttling back while a capture still needs the window to draw.
    demand(target, false);

    expect(target.throttling).toBe(false);
    expect(isBackgroundRenderingRequired(target)).toBe(true);
    expect(target.setCalls).toBe(1);

    hold.release();

    expect(target.throttling).toBe(true);
    expect(isBackgroundRenderingRequired(target)).toBe(false);
    expect(target.setCalls).toBe(2);
  });

  it("reaches Electron only on the first hold and the last release", () => {
    const target = new FakeWebContents();
    const first = holdBackgroundRendering(target);
    const second = holdBackgroundRendering(target);
    expect(target.setCalls).toBe(1);

    first.release();
    first.release();
    expect(target.throttling).toBe(false);
    expect(target.setCalls).toBe(1);

    second.release();
    expect(target.throttling).toBe(true);
    expect(target.setCalls).toBe(2);
  });

  it("outlives a navigation, which clears only the renderer's demand", () => {
    const target = new FakeWebContents();
    installBackgroundRenderingReset(target);
    rendererDemand()(target, true);
    const hold = holdBackgroundRendering(target);
    const set = vi.spyOn(target, "setBackgroundThrottling");

    target.emit("did-navigate");

    expect(target.throttling).toBe(false);
    expect(set).not.toHaveBeenCalledWith(true);

    hold.release();

    expect(target.throttling).toBe(true);
  });
});

/** A window's page on the screen, throttled as every page starts. */
function loadedPage(): PageWithHosts {
  const page = new PageWithHosts();
  installBackgroundRenderingReset(page);
  page.beginLoad();
  page.arrive();
  return page;
}

describe("a page that arrives", () => {
  it("goes to the background when the hold ended before it arrived", () => {
    const page = loadedPage();
    const hold = holdBackgroundRendering(page);
    page.beginLoad();
    hold.release();

    page.arrive();
    page.hideWindow();

    expect(page.isBackground()).toBe(true);
  });

  it("goes to the background when the document handed its own demand back before it arrived", () => {
    const page = loadedPage();
    const demand = rendererDemand();
    demand(page, true);
    page.beginLoad();
    demand(page, false);

    page.arrive();
    page.hideWindow();

    expect(page.isBackground()).toBe(true);
  });

  it.each<[string, (page: PageWithHosts) => { release(): void }]>([
    [
      "before the reload",
      (page) => {
        const hold = holdBackgroundRendering(page);
        page.beginLoad();
        return hold;
      },
    ],
    [
      "while the page was on its way",
      (page) => {
        page.beginLoad();
        return holdBackgroundRendering(page);
      },
    ],
  ])(
    "draws the new page of a hidden window under a hold taken %s",
    (_when, reloadHeld) => {
      const page = loadedPage();
      page.hideWindow();
      const hold = reloadHeld(page);

      page.arrive();

      expect(page.isBackground()).toBe(false);
      hold.release();
      expect(page.isBackground()).toBe(true);
    },
  );

  it("draws under a hold when it is an error page, too", () => {
    const page = loadedPage();
    page.hideWindow();
    const hold = holdBackgroundRendering(page);
    page.beginLoad();

    page.arriveAsErrorPage();

    expect(page.isBackground()).toBe(false);
    hold.release();
    expect(page.isBackground()).toBe(true);
  });

  it("stays undrawn in a hidden window that nobody holds", () => {
    const page = loadedPage();
    page.hideWindow();
    page.beginLoad();

    page.arrive();

    expect(page.isBackground()).toBe(true);
  });
});

describe("an iframe that arrives in the page", () => {
  it("goes to the background with its window when the hold ended before it arrived", () => {
    const page = loadedPage();
    const hold = holdBackgroundRendering(page);
    page.beginFrameLoad();
    hold.release();

    page.arriveInFrame();
    page.hideWindow();

    expect(page.isFrameBackground()).toBe(true);
  });

  it("leaves the document's own demand in place", () => {
    const page = loadedPage();
    rendererDemand()(page, true);
    page.beginFrameLoad();

    page.arriveInFrame();
    page.hideWindow();

    expect(page.isBackground()).toBe(false);
  });
});

describe("a closing window, whose page is destroyed first", () => {
  it("can be released and held again without a throw", () => {
    const page = new PageWithHosts();
    page.beginLoad();
    const hold = holdBackgroundRendering(page);
    page.destroy();

    expect(() => hold.release()).not.toThrow();
    expect(() => holdBackgroundRendering(page).release()).not.toThrow();
  });
});
