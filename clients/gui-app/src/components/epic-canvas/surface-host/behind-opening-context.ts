import { createContext } from "react";

/**
 * How the live chat under an opening is built: behind it, in slices that a
 * reply can be drawn between, until it is hurried, and then in one piece.
 * `null` where no opening is drawn, which builds in one piece from the start.
 */
export interface LiveChatPace {
  readonly isHurried: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  /** Nothing is gained by waiting any longer. For good. */
  readonly hurry: () => void;
}

export const LiveChatPaceContext = createContext<LiveChatPace | null>(null);

export function createLiveChatPace(): LiveChatPace {
  let hurried = false;
  const listeners = new Set<() => void>();
  return {
    isHurried: () => hurried,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hurry: () => {
      if (hurried) return;
      hurried = true;
      listeners.forEach((listener) => listener());
    },
  };
}

/**
 * Calls `hurry` once what is on its way to the screen has been painted: the
 * second frame starts after the first one's paint. Answers how to call it off.
 */
export function hurryOncePainted(hurry: () => void): () => void {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(hurry);
  });
  return () => {
    cancelAnimationFrame(frame);
  };
}
