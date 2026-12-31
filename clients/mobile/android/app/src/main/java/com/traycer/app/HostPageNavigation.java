package com.traycer.app;

/** A committed document can follow links while its resources are still loading. */
final class HostPageNavigation {
    private final String openingUrl;
    private int starts;
    private boolean committed;
    private boolean finished;

    HostPageNavigation(String openingUrl) {
        this.openingUrl = openingUrl;
    }

    void started() {
        starts++;
    }

    void committed() {
        committed = true;
    }

    // Chromium also reports a finish when it aborts a provisional load.
    // Only onPageCommitVisible proves a document has been displayed.
    void finished() {
        finished = true;
    }

    /** Null leaves the error to the page. A replacement can target the same URL. */
    String failure(String url, boolean redirect) {
        if (committed) return null;
        boolean original = !finished && starts == 1 && !redirect && url.equals(openingUrl);
        return original ? "first-load-failed" : "failed";
    }
}
