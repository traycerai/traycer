package com.traycer.app;

import android.app.job.JobParameters;
import android.app.job.JobService;

/**
 * Keeps the process running while PushRegistrationLane has work and the app
 * is stopped, so Android does not freeze it with a push-token request still
 * out or the staged registration still due. It does no work itself: it holds
 * until the lane reports idle, then finishes.
 */
public class PushRegistrationJobService extends JobService {

    @Override
    public boolean onStartJob(JobParameters params) {
        return PushRegistrationLane.get(this).holdWhileBusy(() -> jobFinished(params, false));
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        PushRegistrationLane.get(this).releaseHold();
        return false;
    }
}
