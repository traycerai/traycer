// The global `setTimeout` and `clearTimeout` of the cookie code the test
// bundles: a timer is armed and never fires. The observer's coalescing windows
// then close only on `flush()`, which each phase calls once every change event
// it expects has arrived. Real IPC bounds no gap between two events, and a
// window that closed inside one would split the slice a phase reports. The
// app's own `main.cjs` is not bundled, so its timers still run.
//
// A held timer answers `refresh()` as a Node timer does: the observer re-arms
// a window's quiet period with it on every change.
export function setTimeout() {
  return {
    refresh() {
      return this;
    },
  };
}

export function clearTimeout() {}
