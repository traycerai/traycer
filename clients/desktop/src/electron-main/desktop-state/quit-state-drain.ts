interface DrainedStore {
  flush(): Promise<void>;
  isDrained(): boolean;
}

interface DrainedWindowFile extends DrainedStore {
  /** Grows with every change the file is asked to hold. */
  changeCount(): number;
}

interface WindowSaveFailure {
  readonly error: unknown;
  /** The change count the failed save started at. */
  readonly at: number;
}

/**
 * The end of writing to both state stores, for a quit. A flush alone is not
 * it: the copy of old landing picks starts writes between its steps, and a
 * write in one store can start one in the other (a Clear empties the window
 * file's drafts; a draft's removal there prunes its pick here).
 *
 * Both stores start at once, so neither waits for the other's disk. A change
 * the window file could not save is not tried again, but one made since is.
 * Rejects when the last window change is not saved; the records are by then.
 * The caller bounds the wait.
 */
export async function drainQuitState(deps: {
  /** Ends the copy of old landing picks, answered once it has ended. */
  readonly endPicksCopy: () => Promise<void>;
  readonly windows: DrainedWindowFile;
  readonly service: DrainedStore;
}): Promise<void> {
  const { windows, service } = deps;
  const saveWindows = async (): Promise<WindowSaveFailure | null> => {
    const at = windows.changeCount();
    try {
      await windows.flush();
      return null;
    } catch (error) {
      return { error, at };
    }
  };
  const windowsOwed = (failure: WindowSaveFailure | null): boolean =>
    failure === null
      ? !windows.isDrained()
      : failure.at !== windows.changeCount();

  // The copy's last step can be waiting for a save that only a flush settles.
  let [failure] = await Promise.all([
    saveWindows(),
    service.flush(),
    deps.endPicksCopy(),
  ]);
  do {
    if (windowsOwed(failure)) failure = await saveWindows();
    await service.flush();
  } while (windowsOwed(failure) || !service.isDrained());
  // The file retries on its own, and may have saved since.
  if (failure !== null && !windows.isDrained()) throw failure.error;
}
