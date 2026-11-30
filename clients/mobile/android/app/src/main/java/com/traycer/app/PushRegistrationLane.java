package com.traycer.app;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.util.Log;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The one lane every push-token call to authn takes (see
 * src/push-registration-sender.ts and PushRegistrationSenderPlugin), one
 * request at a time. It belongs to the process, not to an activity, so an
 * activity that is destroyed and recreated keeps the same lane and order.
 *
 * The web layer stages the registration the phone wants as soon as a Push
 * switch changes, and sends it itself after a short coalescing delay while
 * the app stays in the foreground. Once the app leaves it (onPause) the WebView
 * may not run that send, so the lane does. The staged request is one
 * replaceable slot, not a queued request: while the app is away it is sent
 * whenever nothing else is on the wire or waiting, so the web layer's own
 * calls (a sign-out's remove among them) keep their order and a newer stage or
 * a clear replaces it until the moment it starts. It is skipped when authn
 * accepted that exact request last, and each staged value is tried at most
 * once, so a failure never loops; a new stage (even of an earlier value) earns
 * a new try, and the web layer retries on the next resume.
 *
 * Android may freeze a stopped app's process within seconds, threads and
 * all. So when the app leaves the foreground with work left, while it is
 * still visible and an expedited job is still guaranteed to start, the lane
 * schedules PushRegistrationJobService, which keeps the process running until
 * the lane is idle. A job the OS stops early is scheduled again while work is
 * left. The staged request, bearer included, is kept in memory and never
 * written to storage.
 */
final class PushRegistrationLane {

    /** The web layer's own limit for these calls (PUSH_TOKEN_FETCH_TIMEOUT_MS). */
    private static final int TIMEOUT_MS = 10_000;
    private static final int KEEP_ALIVE_JOB_ID = 0x7052_5331;
    private static final String TAG = "PushRegistrationLane";

    private static PushRegistrationLane instance;

    /** Where a send's outcome goes: the status, or null when no answer came. */
    interface Outcome {
        void settled(Integer status);
    }

    static synchronized PushRegistrationLane get(Context context) {
        if (instance == null) {
            instance = new PushRegistrationLane(context.getApplicationContext());
        }
        return instance;
    }

    private final Context context;
    private final ExecutorService network = Executors.newSingleThreadExecutor();

    // Guarded by this.
    private Request staged;
    /**
     * Advanced by every stage that changes the slot; triedGeneration is the
     * one whose value the background send last started.
     */
    private long stagedGeneration;
    private long triedGeneration = -1;
    /** The last request authn accepted, until another one starts. */
    private Request delivered;
    private final ArrayDeque<Item> queue = new ArrayDeque<>();
    private Request inFlight;
    private boolean away;
    /** Run once the lane is idle: the keep-alive job finishing. */
    private Runnable onIdle;

    private PushRegistrationLane(Context context) {
        this.context = context;
    }

    void send(Request request, Outcome outcome) {
        synchronized (this) {
            queue.add(new Item(request, outcome));
            pump();
        }
        settleIdle();
    }

    void stage(Request request) {
        synchronized (this) {
            if (!Objects.equals(staged, request)) {
                staged = request;
                stagedGeneration += 1;
            }
            pump();
        }
        settleIdle();
    }

    /** The app is leaving the foreground (onPause); it is still visible. */
    void appLeft() {
        synchronized (this) {
            away = true;
            pump();
            if (busy()) keepAlive();
        }
        settleIdle();
    }

    /** The app is in the foreground again (onResume). */
    void appReturned() {
        synchronized (this) {
            away = false;
        }
        settleIdle();
    }

    /**
     * The keep-alive job asks whether to keep running. True (and onIdle saved)
     * while the lane has work; false when it is idle already.
     */
    synchronized boolean holdWhileBusy(Runnable whenIdle) {
        if (!busy()) return false;
        onIdle = whenIdle;
        return true;
    }

    /** The OS stopped the job: true asks for it again while work is left. */
    synchronized boolean releaseHold() {
        onIdle = null;
        return busy();
    }

    private boolean busy() {
        return inFlight != null || !queue.isEmpty() || stagedDue() != null;
    }

    private Request stagedDue() {
        if (!away || staged == null) return null;
        if (staged.equals(delivered) || triedGeneration == stagedGeneration) return null;
        return staged;
    }

    /** Starts the next request when nothing is on the wire. Called holding this. */
    private void pump() {
        if (inFlight == null) {
            Item next = queue.poll();
            if (next == null) {
                Request due = stagedDue();
                if (due != null) {
                    triedGeneration = stagedGeneration;
                    next = new Item(due, null);
                }
            }
            if (next != null) {
                inFlight = next.request;
                // What authn holds is unknown until this one answers.
                delivered = null;
                Item started = next;
                network.execute(() -> finish(started, perform(started.request)));
            }
        }
        if (away && busy()) keepAlive();
    }

    private void finish(Item item, Integer status) {
        synchronized (this) {
            inFlight = null;
            if (status != null && status >= 200 && status < 300) {
                delivered = item.request;
            }
            pump();
        }
        if (item.outcome != null) item.outcome.settled(status);
        settleIdle();
    }

    /** Runs the keep-alive job's finish once the lane has nothing left. */
    private void settleIdle() {
        Runnable finish;
        synchronized (this) {
            if (busy() || onIdle == null) return;
            finish = onIdle;
            onIdle = null;
        }
        finish.run();
    }

    /** Schedules the keep-alive job unless it is already scheduled or running. */
    private void keepAlive() {
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler == null || scheduler.getPendingJob(KEEP_ALIVE_JOB_ID) != null) return;
        ComponentName service = new ComponentName(context, PushRegistrationJobService.class);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                JobInfo expedited = new JobInfo.Builder(KEEP_ALIVE_JOB_ID, service).setExpedited(true).build();
                if (scheduler.schedule(expedited) == JobScheduler.RESULT_SUCCESS) return;
            }
            scheduler.schedule(new JobInfo.Builder(KEEP_ALIVE_JOB_ID, service).setOverrideDeadline(0).build());
        } catch (RuntimeException error) {
            // A refused schedule: the lane still runs for as long as the OS
            // lets the process run, and the next start of work asks again.
            Log.w(TAG, "keep-alive job not scheduled", error);
        }
    }

    /** The response status, or null when no answer came. */
    private static Integer perform(Request request) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(request.url).openConnection();
            // Redirects are answers, not detours: the web layer's fetch uses
            // redirect: "manual", and a 3xx reaches it as a failed call.
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Authorization", "Bearer " + request.bearer);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "application/json");
            byte[] body = request.body.getBytes(StandardCharsets.UTF_8);
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
            return connection.getResponseCode();
        } catch (IOException | RuntimeException error) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static final class Item {

        final Request request;
        /** The web layer's call, or null for the background send of the staged request. */
        final Outcome outcome;

        Item(Request request, Outcome outcome) {
            this.request = request;
            this.outcome = outcome;
        }
    }

    static final class Request {

        final String url;
        final String bearer;
        final String body;

        private Request(String url, String bearer, String body) {
            this.url = url;
            this.bearer = bearer;
            this.body = body;
        }

        static Request of(String url, String bearer, String body) {
            if (url == null || bearer == null || bearer.isEmpty() || body == null) return null;
            return new Request(url, bearer, body);
        }

        @Override
        public boolean equals(Object other) {
            if (this == other) return true;
            if (!(other instanceof Request)) return false;
            Request that = (Request) other;
            return url.equals(that.url) && bearer.equals(that.bearer) && body.equals(that.body);
        }

        @Override
        public int hashCode() {
            return Objects.hash(url, bearer, body);
        }
    }
}
