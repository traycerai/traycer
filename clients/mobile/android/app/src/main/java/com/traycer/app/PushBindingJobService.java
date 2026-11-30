package com.traycer.app;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.PersistableBundle;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Sends what PushBindingStore must still deliver once the app is stopped: the
 * journaled sign-out removes (PushBindingStore.REMOVE_JOB_ID) or the dirty
 * switch set (PREFS_JOB_ID). The work runs on its own thread. A retry is
 * scheduled only after this job finished, and only while this job's
 * generation is still its kind's newest, so a worker a newer schedule replaced
 * never replaces that newer job. A job the OS stops while still current (lost
 * network, time up) is run again by the OS, with the same snapshot; its
 * worker then drops its own late finish and retry.
 */
public class PushBindingJobService extends JobService {

    static final String GENERATION = "generation";

    /** Per running job id: set once the OS stopped that job. */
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
                boolean retry = store.runJob(jobId, generation, snapshot, stop);
                stopped.remove(jobId, stop);
                if (stop.get()) return;
                jobFinished(params, false);
                if (retry) store.scheduleRetry(jobId, generation, snapshot);
            },
            "push-binding-job"
        ).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        int jobId = params.getJobId();
        AtomicBoolean stop = stopped.get(jobId);
        if (stop != null) stop.set(true);
        long generation = params.getExtras().getLong(GENERATION, -1);
        // Still the kind's newest: the OS runs it again. Replaced: the newer
        // job covers its work.
        return PushBindingStore.get(getApplicationContext()).isCurrentJob(jobId, generation);
    }
}
