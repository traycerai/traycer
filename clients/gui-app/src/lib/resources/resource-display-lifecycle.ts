import { createReturnPauseLifecycle } from "@/lib/registries/return-pause-lifecycle";

// Shell suspension and page hide are events, with no replay for a new
// reader. Keep them for the window even when it has no status bar.
export const resourceDisplayLifecycle = createReturnPauseLifecycle();
