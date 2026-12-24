import { useEffect } from "react";
import { attachGuestFramePressRelay } from "@/lib/guest-frame-press-relay";

/**
 * The guest-frame press relay (`lib/guest-frame-press-relay.ts`) for a frame
 * React renders: a press inside the frame `readFrame` returns counts as a
 * press on the frame element for every overlay on the page.
 */
export function useGuestFramePressRelay(readFrame: () => Element | null): void {
  useEffect(() => attachGuestFramePressRelay(readFrame, document), [readFrame]);
}
