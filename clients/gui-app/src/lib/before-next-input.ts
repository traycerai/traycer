/** Each comes before what a key, a click, a paste or a drop changes. */
const INPUTS = [
  "keydown",
  "beforeinput",
  "paste",
  "drop",
  "pointerdown",
] as const;

/** What a person presses a button with. */
const PRESSES = ["keydown", "click"] as const;

/**
 * Runs `work` once everything the current press started that waits for nothing
 * outside it is done: when the press reaches the window, before the page is
 * drawn again. Where it never does, `work` runs in the next task, or before the
 * person's next input when that comes first.
 */
export function beforeNextInput(work: () => void): void {
  const turn = new MessageChannel();
  let stepsDone = false;
  const run = (): void => {
    turn.port1.close();
    for (const input of INPUTS) window.removeEventListener(input, run, true);
    for (const press of PRESSES) window.removeEventListener(press, atWindow);
    work();
  };
  // Between two listeners a browser finishes the steps the first one started,
  // unless a script sent the event.
  const atWindow = (): void => {
    if (stepsDone) run();
  };
  queueMicrotask(() => {
    stepsDone = true;
  });
  turn.port1.onmessage = run;
  for (const input of INPUTS) window.addEventListener(input, run, true);
  for (const press of PRESSES) window.addEventListener(press, atWindow);
  turn.port2.postMessage(null);
}
