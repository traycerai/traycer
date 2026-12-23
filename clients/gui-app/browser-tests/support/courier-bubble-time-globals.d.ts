/**
 * The page-side probe of `src/__tests__/browser/courier-bubble-time.tsx`. One
 * ambient declaration, so the specs that drive that fixture never re-declare
 * the same `Window` member with different shapes.
 */
interface Window {
  __bubbleTime?: {
    readonly ready: true;
    readonly accept: () => void;
    readonly setLastText: (text: string) => void;
    /** Replaces the send time of the person's last message, in ms. */
    readonly setLastAt: (at: number) => void;
  };
}
