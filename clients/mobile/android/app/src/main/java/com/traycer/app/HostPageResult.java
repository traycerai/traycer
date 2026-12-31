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

    void onActivityResult(String returnedViewId, String reason) {
        // A crashed activity may have no result intent.
        if (reason == null) settle("failed");
        else if (!viewId.equals(returnedViewId)) settle("ended");
        else settle(reason);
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
