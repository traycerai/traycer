package com.traycer.app;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.PersistableBundle;

/**
 * Sends what PushBindingStore must still deliver once the app is stopped: the
 * journaled sign-out removes (PushBindingStore.REMOVE_JOB_ID) or the dirty
 * switch set (PREFS_JOB_ID). The work runs on its own thread, and everything
 * that touches the disk runs there. A retry is the OS running this same job
 * again, with the same snapshot, after its backoff: the job is never finished
 * before its retry is certain, so the OS holds the work through a process
 * death or a stop.
 *
 * A stop ends the run of its own schedule and no other: the OS may replace a
 * job whose run is still starting, and start the replacement before it stops
 * that run, so a job id does not say which run a stop is for. The schedule's
 * id in the extras does. A rerun of one schedule keeps the id, and the OS
 * starts it only after the earlier run's stop. A stopped run finishes the
 * request on the wire and starts no other. Every run calls jobFinished at its
 * end: the OS ignores it from a run that is no longer its own, and no run is
 * left waiting for its time limit.
 */
public class PushBindingJobService extends JobService {

    @Override
    public boolean onStartJob(JobParameters params) {
        int jobId = params.getJobId();
        PersistableBundle extras = params.getExtras();
        PushBindingStore.Snapshot snapshot = PushBindingAndroid.snapshotOf(extras);
        PushBindingStore store = PushBindingStore.get(getApplicationContext());
        PushBindingStore.Run run = store.startRun(PushBindingAndroid.scheduleOf(extras));
        new Thread(() -> store.runJob(jobId, snapshot, run, retry -> jobFinished(params, retry)),
            "push-binding-job").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        PushBindingStore.get(getApplicationContext()).stopRun(PushBindingAndroid.scheduleOf(params.getExtras()));
        // Run it again: a rerun with nothing left to send sends nothing. (The
        // OS does not rerun a job a newer schedule replaced.)
        return true;
    }
}
