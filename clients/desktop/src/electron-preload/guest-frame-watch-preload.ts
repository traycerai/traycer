import {
  GUEST_FRAME_WATCH_GLOBAL,
  type GuestFrameWatch,
} from "../ipc-contracts/guest-frame-watch";

/**
 * Counts a guest document's scrolls, and input that can scroll it, from its
 * start, before any page script runs: every frame's document, since guests
 * run their preloads in each frame. Listeners on one target run in the order
 * they were added and one may stop the rest, so the page's own listeners, all
 * added after these, can neither run first nor hide an event from them. The
 * desktop reads the counts over CDP while it screenshots a frame
 * (`GuestFrameWatch`).
 */
let sequence = 0;
const scrolled = new WeakMap<EventTarget, number>();
const listening = { capture: true, passive: true };
const note = (event: Event): void => {
  sequence += 1;
  if (event.target !== null) scrolled.set(event.target, sequence);
};
addEventListener("scroll", note, listening);
addEventListener("scrollend", note, listening);

let inputs = 0;
const count = (): void => {
  inputs += 1;
};
for (const type of [
  "wheel",
  "touchstart",
  "touchmove",
  "pointerdown",
  "keydown",
]) {
  addEventListener(type, count, listening);
}

// An event of a type no page uses: whether these listeners are still there.
const own = `traycer-frame-watch-${Math.random().toString(36).slice(2)}`;
let heard = false;
addEventListener(
  own,
  () => {
    heard = true;
  },
  listening,
);

const watch: GuestFrameWatch = {
  sequence: () => sequence,
  scrolledSince: (target, since) => (scrolled.get(target) ?? 0) > since,
  inputs: () => inputs,
  alive: () => {
    heard = false;
    dispatchEvent(new Event(own));
    return heard;
  },
};
Object.defineProperty(globalThis, GUEST_FRAME_WATCH_GLOBAL, {
  value: watch,
  configurable: true,
});
