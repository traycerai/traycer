package com.traycer.app;

import android.app.Application;

/**
 * Starts crash reporting first thing in every process the app runs, before
 * any activity, service or the Capacitor bridge, so their failures are
 * reported too.
 */
public class TraycerApplication extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        NativeCrashReporting.start(this);
    }
}
