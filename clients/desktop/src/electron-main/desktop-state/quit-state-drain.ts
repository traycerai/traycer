interface DrainedStore {
  flush(): Promise<void>;
  isDrained(): boolean;
}

/**
 * The end of writing to both state stores, for a quit. A flush alone is not
 * it: the copy of old landing picks starts writes between its steps, and a
 * write in one store can start one in the other (a Clear empties the window
 * file's drafts; a draft's removal there prunes its pick here).
 *
 * A window file that cannot be saved is not waited for; its own flush at quit
 * reports it. The caller bounds the wait.
 */
export async function drainQuitState(deps: {
  /** Ends the copy of old landing picks, answered once it has ended. */
  readonly endPicksCopy: () => Promise<void>;
  readonly windows: DrainedStore;
  readonly service: DrainedStore;
}): Promise<void> {
  // The copy's last step can be waiting for a save that only a flush settles.
  await Promise.all([deps.endPicksCopy(), deps.service.flush()]);
  let windowsSaved: boolean;
  do {
    windowsSaved = await deps.windows.flush().then(
      () => true,
      () => false,
    );
    await deps.service.flush();
  } while (
    (windowsSaved && !deps.windows.isDrained()) ||
    !deps.service.isDrained()
  );
}
