/**
 * jsdom has no Web Animations. A test that renders what the old-history fold
 * animates (the old rows closing into it, the rows it opens fading in)
 * installs this for the length of one case: `Element.prototype.animate`
 * returns a double with what the product reads of an animation, and the test
 * ends the closing by finishing it, as the browser does.
 */

type Listener = () => void;

export interface AnimationDouble {
  /** Whether the double was cancelled. */
  readonly cancelled: boolean;
  readonly finished: Promise<void>;
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
  cancel(): void;
  pause(): void;
  play(): void;
}

export interface AnimationDoubles {
  /** Every animation started since the install, in order. */
  readonly started: readonly AnimationDouble[];
  /** Fires `finish` on every animation that has not ended. */
  finishAll(): void;
  /** Puts jsdom back as it was. */
  restore(): void;
}

export function installAnimationDouble(): AnimationDoubles {
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "animate",
  );
  const started: AnimationDouble[] = [];
  const finishers: Array<() => void> = [];
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value: (): AnimationDouble => {
      const listeners = new Set<Listener>();
      let cancelled = false;
      let ended = false;
      const double: AnimationDouble = {
        get cancelled() {
          return cancelled;
        },
        finished: new Promise<void>(() => undefined),
        addEventListener: (type, listener) => {
          if (type === "finish") listeners.add(listener);
        },
        removeEventListener: (type, listener) => {
          if (type === "finish") listeners.delete(listener);
        },
        cancel: () => {
          cancelled = true;
        },
        pause: () => undefined,
        play: () => undefined,
      };
      started.push(double);
      finishers.push(() => {
        if (ended || cancelled) return;
        ended = true;
        for (const listener of [...listeners]) listener();
      });
      return double;
    },
  });
  return {
    started,
    finishAll: () => {
      for (const finish of finishers) finish();
    },
    restore: () => {
      if (original === undefined) {
        Reflect.deleteProperty(Element.prototype, "animate");
      } else {
        Object.defineProperty(Element.prototype, "animate", original);
      }
    },
  };
}
