package com.traycer.app;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Sends what PushBindingStore must still deliver once the app is stopped: the
 * journaled sign-out removes (PushBindingStore.REMOVE_JOB_ID) or the dirty
 * switch set (PREFS_JOB_ID). The work runs on its own thread. A retry is the
 * OS running this same job again, with the same generation and snapshot, after
 * its backoff: the job is never finished before its retry is certain, so the
 * OS holds the work through a process death or a stop. A job a newer schedule
 * of its kind replaced is not run again, and neither is one whose attempts are
 * spent. Everything that touches the disk runs on the worker; the main thread
 * only answers the OS, so a slow write never holds up a stop.
 */
public class PushBindingJobService extends JobService {

    static final String GENERATION = "generation";

    private final Handler main = new Handler(Looper.getMainLooper());
    /** Per running job id: set once the OS stopped that run. */
    private final ConcurrentHashMap<Integer, AtomicBoolean> stopped = new ConcurrentHashMap<>();

    @Override
    public boolean onStartJob(JobParameters params) {
        int jobId = params.getJobId();
        PersistableBundle extras = params.getExtras();
        long generation = extras.getLong(GENERATION, -1);
        PushBindingStore.Snapshot snapshot = PushBindingAndroid.snapshotOf(extras);
        PushBindingStore store = PushBindingStore.get(getApplicationContext());
        AtomicBoolean stop = new AtomicBoolean(false);
        stopped.put(jobId, stop);
        new Thread(
            () -> {
                boolean again =
                    store.runJob(jobId, generation, snapshot, stop) &&
                    store.recordRetry(jobId, generation, snapshot);
                main.post(() -> {
                    stopped.remove(jobId, stop);
                    // Stopped meanwhile: onStopJob answered for this run.
                    if (!stop.get()) jobFinished(params, again);
                });
            },
            "push-binding-job"
        ).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        AtomicBoolean stop = stopped.get(params.getJobId());
        if (stop != null) stop.set(true);
        // Run it again: a rerun with nothing left to send, or of a replaced
        // generation, sends nothing. (The OS does not rerun a job a newer
        // schedule replaced.)
        return true;
    }
}
