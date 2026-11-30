package com.traycer.app;

import android.app.job.JobParameters;
import android.app.job.JobService;

/**
 * Sends what PushBindingStore must still deliver once the app is stopped: the
 * journaled sign-out removes (PushBindingStore.REMOVE_JOB_ID) or the dirty
 * switch set (PREFS_JOB_ID). The work runs on its own thread; a retry is
 * scheduled only after this job finished, so it never stops the running one.
 */
public class PushBindingJobService extends JobService {

    @Override
    public boolean onStartJob(JobParameters params) {
        int jobId = params.getJobId();
        PushBindingStore store = PushBindingStore.get(getApplicationContext());
        new Thread(
            () -> {
                boolean retry = store.runJob(jobId);
                jobFinished(params, false);
                if (retry) store.scheduleRetry(jobId);
            },
            "push-binding-job"
        ).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        // Stopped before it finished (constraints lost, time up): ask again.
        return true;
    }
}
