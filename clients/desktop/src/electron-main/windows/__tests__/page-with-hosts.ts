import { EventEmitter } from "node:events";
import type { BackgroundRenderingWindow } from "../background-rendering";

/** One of a page's hosts: what Chromium shows or hides, and Electron pins. */
interface FakePageHost {
  neverHide: boolean;
  shown: boolean;
}

const PROCESS_ID = 1;
const ROUTING_ID = 1;

/**
 * A window's or a browser tab's page as Electron 45 treats it. It has no host
 * until its first load is asked for, so a throttling call made before that
 * shows nothing. A new host starts hidden and takes "never hide" from the
 * throttling setting as it is made. As its page arrives it is shown, unless the
 * window is hidden. Every load after the first gets a host of its own, which
 * takes over only then. So does the load of an iframe with a process of its
 * own. An error page's host is made as the load fails. A throttling call
 * reaches the current hosts and no other: on hides them in a hidden window, off
 * shows the page, and its iframe only when the page was hidden. A copy that
 * keeps the page hidden paints it until the copy ends, and nothing hides it
 * before then.
 */
export class PageWithHosts
  extends EventEmitter
  implements BackgroundRenderingWindow
{
  private current: FakePageHost | null = null;
  private pending: FakePageHost | null = null;
  private frame: FakePageHost | null = null;
  private pendingFrame: FakePageHost | null = null;
  private windowHidden = false;
  private copyPending = false;
  private throttlingAllowed = true;
  private destroyed = false;

  beginLoad(): void {
    const host = this.newHost();
    if (this.current === null) this.current = host;
    else this.pending = host;
  }

  beginFrameLoad(): void {
    this.pendingFrame = this.newHost();
  }

  getBackgroundThrottling(): boolean {
    this.assertAlive();
    return this.throttlingAllowed;
  }

  setBackgroundThrottling(allowed: boolean): void {
    this.assertAlive();
    this.throttlingAllowed = allowed;
    const pageWasHidden = this.isBackground();
    for (const host of [this.current, this.frame]) {
      if (host === null) continue;
      host.neverHide = !allowed;
      if (!allowed && pageWasHidden) host.shown = true;
    }
    this.hideCurrent();
  }

  arrive(): void {
    this.showArrived();
    this.emitFrameNavigation(true);
    this.emit("did-navigate");
  }

  arriveInFrame(): void {
    this.frame = this.pendingFrame;
    this.pendingFrame = null;
    if (this.frame !== null) this.frame.shown = this.isPainting();
    this.emitFrameNavigation(false);
  }

  /** Chromium's error page arrives in its place, which is no navigation. */
  arriveAsErrorPage(): void {
    this.pending = this.newHost();
    this.showArrived();
    const isMainFrame = true;
    for (const event of ["did-fail-provisional-load", "did-fail-load"]) {
      this.emit(
        event,
        {},
        -105,
        "ERR_NAME_NOT_RESOLVED",
        "https://example.test/",
        isMainFrame,
        PROCESS_ID,
        ROUTING_ID,
      );
    }
  }

  beginCopy(): void {
    this.copyPending = true;
    for (const host of [this.current, this.frame])
      if (host !== null) host.shown = true;
  }

  endCopy(): void {
    this.copyPending = false;
    this.hideCurrent();
  }

  /** Whether the page's process is a background one. */
  isBackground(): boolean {
    return this.current?.shown !== true;
  }

  /** The same for the process of the page's iframe. */
  isFrameBackground(): boolean {
    return this.frame?.shown !== true;
  }

  private newHost(): FakePageHost {
    return { neverHide: !this.throttlingAllowed, shown: false };
  }

  private emitFrameNavigation(isMainFrame: boolean): void {
    this.emit(
      "did-frame-navigate",
      {},
      "https://example.test/",
      200,
      "OK",
      isMainFrame,
      PROCESS_ID,
      ROUTING_ID,
    );
  }

  private showArrived(): void {
    this.current = this.pending ?? this.current;
    this.pending = null;
    this.frame = null;
    if (this.current !== null) this.current.shown = this.isPainting();
  }

  hideWindow(): void {
    this.windowHidden = true;
    this.hideCurrent();
  }

  private isPainting(): boolean {
    return !this.windowHidden || this.copyPending;
  }

  private hideCurrent(): void {
    if (this.isPainting()) return;
    for (const host of [this.current, this.frame])
      if (host !== null && !host.neverHide) host.shown = false;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    this.destroyed = true;
  }

  private assertAlive(): void {
    if (this.destroyed) throw new Error("Object has been destroyed");
  }
}
