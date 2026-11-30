package com.traycer.app;

import android.app.job.JobParameters;
import android.app.job.JobService;

/**
 * Keeps the process running while PushRegistrationLane needs it (see its
 * class comment), so Android does not freeze it with a push-token request
 * still out or the staged registration still due. It does no work itself: it
 * holds until the lane no longer needs it, then finishes.
 */
public class PushRegistrationJobService extends JobService {

    @Override
    public boolean onStartJob(JobParameters params) {
        return PushRegistrationLane.get(this).holdWhileBusy(params.getJobId(), () -> jobFinished(params, false));
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return PushRegistrationLane.get(this).releaseHold(params.getJobId());
    }
}
