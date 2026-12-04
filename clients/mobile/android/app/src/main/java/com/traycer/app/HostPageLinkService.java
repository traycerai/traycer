package com.traycer.app;

import android.app.Service;
import android.content.Intent;
import android.os.Binder;
import android.os.IBinder;

/**
 * Runs in the app's main process, where the host session and the in-app proxy
 * live, and is bound by {@link HostPageActivity} from its own process. The
 * binding holds the main process at the view's priority while the view is in
 * front, so the system does not reclaim the process the page's traffic depends
 * on; and when the main process dies anyway, the view sees the binding drop and
 * closes.
 */
public class HostPageLinkService extends Service {
    private final IBinder binder = new Binder();

    @Override
    public IBinder onBind(Intent intent) {
        return binder;
    }
}
