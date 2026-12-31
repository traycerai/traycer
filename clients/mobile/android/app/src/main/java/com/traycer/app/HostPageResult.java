package com.traycer.app;

import java.util.function.Consumer;

/** Main thread. Only the activity can confirm what closed this view. */
final class HostPageResult {
    private final String viewId;
    private final Consumer<String> finish;
    private boolean settled;

    HostPageResult(String viewId, Consumer<String> finish) {
        this.viewId = viewId;
        this.finish = finish;
    }

    void onActivityResult(boolean resultOk, String returnedViewId, String reason) {
        // Relaunching MainActivity can clear a working page before onStop returns a reason.
        if (!resultOk || !viewId.equals(returnedViewId) || reason == null) {
            settle("ended");
            return;
        }
        settle(reason);
    }

    void onTimeout() {
        // Back or background may have won, with the result still in transit.
        settle("ended");
    }

    private void settle(String reason) {
        if (settled) return;
        settled = true;
        finish.accept(reason);
    }
}
