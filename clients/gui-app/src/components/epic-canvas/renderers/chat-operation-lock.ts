// Installed phone views have one writer document. Keep the reservation on
// that document so separate mounts (even separate module copies) agree.
const chatLocks = Symbol.for("traycer.chat-operation-locks");

export async function withChatLock(
  name: string,
  options: { readonly ifAvailable: true } | { readonly signal: AbortSignal },
  run: (held: boolean) => Promise<void>,
): Promise<void> {
  const browser: { readonly locks?: LockManager } = navigator;
  if (browser.locks !== undefined) {
    return browser.locks.request(name, options, (lock) => run(lock !== null));
  }
  const page: Document & { [chatLocks]?: Map<string, Promise<void>> } =
    document;
  const pending = (page[chatLocks] ??= new Map<string, Promise<void>>());
  const previous = pending.get(name);
  if (previous && "ifAvailable" in options) return run(false);
  const turn = Promise.withResolvers<void>();
  pending.set(name, turn.promise);
  try {
    if (previous) await previous;
    if ("signal" in options && options.signal.aborted) return;
    await run(true);
  } finally {
    if (pending.get(name) === turn.promise) pending.delete(name);
    turn.resolve();
  }
}
