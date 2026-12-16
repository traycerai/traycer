/**
 * What a Send's answered placement waits for before its task takes the
 * draft's slot: the code the task surface draws with. The tab host that draws
 * the slot installs it while mounted (`TopLevelTabHost`); with none mounted,
 * nothing draws the task and nothing waits.
 */
type TaskSurfaceWait = () => Promise<void> | null;

let installed: TaskSurfaceWait | null = null;

/** Installs `wait` until the returned uninstall runs. */
export function installTaskSurfaceWait(wait: TaskSurfaceWait): () => void {
  installed = wait;
  return () => {
    if (installed === wait) installed = null;
  };
}

/**
 * Runs `place` once the task surface can draw: now when its code is here,
 * else when its load settles. A load that fails places all the same, and the
 * surface reports the failure as it does for any task.
 */
export function whenTaskSurfaceDraws(place: () => void): void {
  const loading = installed?.() ?? null;
  if (loading === null) place();
  else void loading.then(place, place);
}
