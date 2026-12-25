/** A tab that can have its window's touch. */
export interface WindowTouchTab {
  /** Another tab waits for the window's touch, which this one has. */
  noteWaitedFor(): void;
}

/**
 * Chromium takes all touch in a window for one gesture: until it has counted
 * every finger off, each further one goes to the page the first landed on, in
 * whatever tab it was sent. So one tab at a time has the window's touch, from
 * before its first finger goes out until Chromium counts none of it.
 */
export class WindowTouch {
  private tab: WindowTouchTab | null = null;
  /** In the order they came. */
  private readonly waiting = new Set<() => void>();

  /** Whether `tab` has the window's touch, taken now if no tab had it. */
  take(tab: WindowTouchTab): boolean {
    this.tab ??= tab;
    return this.tab === tab;
  }

  leave(tab: WindowTouchTab): void {
    if (this.tab !== tab) return;
    this.tab = null;
    for (const wake of Array.from(this.waiting)) wake();
  }

  /** Settles once a tab has left, with false after `ms` or when `stop` aborts. */
  whenLeft(ms: number, stop: AbortSignal | undefined): Promise<boolean> {
    if (ms <= 0 || stop?.aborted === true) return Promise.resolve(false);
    this.tab?.noteWaitedFor();
    return new Promise((resolve) => {
      const settle = (hasLeft: boolean): void => {
        clearTimeout(timer);
        this.waiting.delete(wake);
        stop?.removeEventListener("abort", cancel);
        resolve(hasLeft);
      };
      const wake = (): void => settle(true);
      const cancel = (): void => settle(false);
      const timer = setTimeout(cancel, ms);
      this.waiting.add(wake);
      stop?.addEventListener("abort", cancel, { once: true });
    });
  }
}

/** By the page that shows the window's tabs. */
const windows = new WeakMap<object, WindowTouch>();

export function windowTouchOf(contents: {
  readonly hostWebContents?: object | null;
}): WindowTouch {
  const host = contents.hostWebContents ?? contents;
  const known = windows.get(host);
  if (known !== undefined) return known;
  const touch = new WindowTouch();
  windows.set(host, touch);
  return touch;
}
