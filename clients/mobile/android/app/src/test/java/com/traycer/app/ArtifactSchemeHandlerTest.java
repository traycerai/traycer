package com.traycer.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.fail;

import android.net.Uri;
import android.util.Base64;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONException;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * The WebView reads artifact bodies on fewer threads than there are files in
 * flight, so each body must make progress without waiting on any other body.
 * A shared, bounded feeder breaks that: it fills with bodies nobody is reading
 * while the readers wait on bodies queued behind them, and nothing times out.
 * One reader per file would hide it, so the jam case uses fewer.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class ArtifactSchemeHandlerTest {

    /** The handler's span size, which is private to it. */
    private static final int SPAN_BYTES = 4 * 1024 * 1024;
    /** Larger than one span, so each reader also asks the page for a later span while the others wait. */
    private static final int JAM_FILE_BYTES = SPAN_BYTES + 1;
    /** More files than readers, and more than a small fixed pool could feed. */
    private static final int FILES_IN_FLIGHT = 8;
    /** Fewer readers than files, which is how the WebView drains bodies. */
    private static final int READERS = 2;
    private static final String MEDIA_TYPE = "application/octet-stream";
    /** One response's identity, shared by every span of the original file. */
    private static final String REPRESENTATION = "a".repeat(64);
    /** The same size and media type, under another identity: a replacement. */
    private static final String REPLACEMENT = "b".repeat(64);
    private static final long WAIT_SECONDS = 10;

    private Page page;
    private ArtifactSchemeHandler handler;
    private ExecutorService readers;

    @Before
    public void setUp() {
        page = new Page();
        handler = new ArtifactSchemeHandler(page);
        page.handler = handler;
    }

    @After
    public void releaseWaitingReaders() {
        // The handler's own span wait is five minutes. Closing here is what
        // lets a timed-out reader return instead of holding the Gradle worker.
        if (handler != null) handler.close();
        if (readers != null) readers.shutdownNow();
    }

    @Test
    public void jam_twoReadersStartingOnTheLastOfEightFiles_everyBodyArrivesWhole() throws Exception {
        byte[][] files = new byte[FILES_IN_FLIGHT][];
        InputStream[] bodies = new InputStream[FILES_IN_FLIGHT];
        for (int i = 0; i < FILES_IN_FLIGHT; i++) {
            files[i] = fileBytes(JAM_FILE_BYTES, i + 1);
            bodies[i] = open("f" + i + ".bin", files[i]);
        }
        // Submit last-first onto two threads, so they start on the files
        // intercepted last and only then move on to the earlier ones.
        readers = daemonPool(READERS);
        List<Future<byte[]>> received = new ArrayList<>();
        for (int i = FILES_IN_FLIGHT - 1; i >= 0; i--) {
            InputStream body = bodies[i];
            received.add(readers.submit(() -> readAll(body)));
        }
        for (int n = 0; n < FILES_IN_FLIGHT; n++) {
            int index = FILES_IN_FLIGHT - 1 - n;
            byte[] actual;
            try {
                actual = received.get(n).get(WAIT_SECONDS, TimeUnit.SECONDS);
            } catch (TimeoutException timedOut) {
                throw new AssertionError(
                    "f" + index + ".bin did not arrive within " + WAIT_SECONDS + "s", timedOut);
            }
            assertArrayEquals("f" + index + ".bin", files[index], actual);
        }
    }

    @Test
    public void span_aFileLargerThanOneSpan_arrivesWholeAndLaterSpansUseTheRightOffsets() throws Exception {
        int size = 9 * 1024 * 1024;
        byte[] file = fileBytes(size, 9);
        byte[] actual = readAll(open("wide.bin", file));
        assertArrayEquals(file, actual);
        List<SpanRequest> spans = page.spans();
        List<Long> offsets = new ArrayList<>();
        List<Integer> lengths = new ArrayList<>();
        for (SpanRequest span : spans) {
            assertEquals("wide.bin", span.path);
            offsets.add(span.offset);
            lengths.add(span.length);
        }
        assertEquals(Arrays.asList(0L, (long) SPAN_BYTES, 2L * SPAN_BYTES), offsets);
        assertEquals(Arrays.asList(SPAN_BYTES, SPAN_BYTES, SPAN_BYTES), lengths);
    }

    @Test
    public void failure_aLaterSpanUnavailable_isAnIOExceptionNotACleanEnd() throws Exception {
        page.unavailableLaterSpans = true;
        int total = SPAN_BYTES + 1;
        InputStream body = open("partial.bin", fileBytes(total, 3));
        byte[] buffer = new byte[64 * 1024];
        int read = 0;
        try {
            while (read < total) {
                int n = body.read(buffer);
                if (n == -1) fail("clean end after " + read + " of " + total + " bytes");
                read += n;
            }
            fail("read the declared total without an error");
        } catch (IOException expected) {
            assertEquals(SPAN_BYTES, read);
            assertFalse(expected instanceof EOFException);
        }
    }

    @Test
    public void identity_aLaterSpanFromAReplacementOfEqualSizeAndType_isAnIOExceptionNotACleanEnd() throws Exception {
        page.laterRepresentationId = REPLACEMENT;
        int total = SPAN_BYTES + 1;
        InputStream body = open("swapped.bin", fileBytes(total, 6));
        byte[] buffer = new byte[64 * 1024];
        int read = 0;
        try {
            while (read < total) {
                int n = body.read(buffer);
                if (n == -1) fail("clean end after " + read + " of " + total + " bytes");
                read += n;
            }
            fail("read the declared total across a replaced file");
        } catch (IOException expected) {
            assertEquals(SPAN_BYTES, read);
            assertFalse(expected instanceof EOFException);
        }
    }

    @Test
    public void identity_everySpanOfOneStableFile_arrivesAsOneBodyUnderOneIdentity() throws Exception {
        byte[] file = fileBytes(2 * SPAN_BYTES + 5, 7);
        assertArrayEquals(file, readAll(open("stable.bin", file)));
        assertEquals(Arrays.asList(REPRESENTATION), page.answeredIdentities());
    }

    @Test
    public void identity_aFirstSpanWithoutAValidIdentity_isRefusedBeforeAnyByteIsServed() {
        String[] invalid = {null, "", "a".repeat(63), "A".repeat(64), "g".repeat(64)};
        for (String representationId : invalid) {
            page = new Page();
            handler = new ArtifactSchemeHandler(page);
            page.handler = handler;
            page.representationId = representationId;
            page.files.put("refused.bin", fileBytes(16, 8));

            WebResourceResponse response = handler.intercept(new FileRequest("refused.bin"));

            assertEquals(String.valueOf(representationId), 503, response.getStatusCode());
        }
    }

    @Test
    public void close_whileAReaderWaitsForALaterSpan_releasesItAndCancelsThatRequest() throws Exception {
        page.heldLaterSpans = new CountDownLatch(2);
        InputStream first = open("a.bin", fileBytes(SPAN_BYTES + 1, 4));
        InputStream second = open("b.bin", fileBytes(SPAN_BYTES + 1, 5));
        CountDownLatch readingLaterSpan = new CountDownLatch(2);
        readers = daemonPool(2);
        Future<Void> readerA = readers.submit(() -> readUntilLaterSpan(first, readingLaterSpan));
        Future<Void> readerB = readers.submit(() -> readUntilLaterSpan(second, readingLaterSpan));
        if (!readingLaterSpan.await(WAIT_SECONDS, TimeUnit.SECONDS)) {
            fail("reader never reached the later span");
        }
        if (!page.heldLaterSpans.await(WAIT_SECONDS, TimeUnit.SECONDS)) {
            fail("later span was never requested");
        }
        String firstRequest = requestId("a.bin");
        String secondRequest = requestId("b.bin");

        first.close();
        assertEquals(Collections.singletonList(firstRequest), page.cancels());
        assertIoException(readerA);
        assertFalse(readerB.isDone());

        handler.close();
        assertEquals(Arrays.asList(firstRequest, secondRequest), page.cancels());
        assertIoException(readerB);
    }

    /** Reads the first span, then blocks in the read that needs the next one. */
    private static Void readUntilLaterSpan(InputStream body, CountDownLatch readingLaterSpan) throws IOException {
        readExactly(body, SPAN_BYTES);
        readingLaterSpan.countDown();
        int n = body.read(new byte[1]);
        if (n == -1) throw new EOFException("clean end while waiting for a later span");
        throw new AssertionError("later span returned " + n + " bytes");
    }

    private InputStream open(String path, byte[] body) {
        page.files.put(path, body);
        WebResourceResponse response = handler.intercept(new FileRequest(path));
        if (page.responderFailure.get() != null) {
            throw new AssertionError("page failed while answering " + path, page.responderFailure.get());
        }
        assertEquals(path, 200, response.getStatusCode());
        return response.getData();
    }

    private String requestId(String path) {
        for (SpanRequest span : page.spans()) {
            if (path.equals(span.path) && span.offset == SPAN_BYTES) return span.requestId;
        }
        throw new AssertionError("no later span requested for " + path);
    }

    /** A cancelled body must fail its reader; a clean end would pass a cut file off as whole. */
    private static void assertIoException(Future<Void> reader) throws Exception {
        try {
            reader.get(WAIT_SECONDS, TimeUnit.SECONDS);
            fail("reader finished the body");
        } catch (ExecutionException finished) {
            Throwable cause = finished.getCause();
            if (!(cause instanceof IOException) || cause instanceof EOFException) throw finished;
        }
    }

    private static ExecutorService daemonPool(int threads) {
        return Executors.newFixedThreadPool(threads, runnable -> {
            Thread thread = new Thread(runnable, "artifact-reader");
            thread.setDaemon(true);
            return thread;
        });
    }

    private static byte[] fileBytes(int size, int seed) {
        byte[] bytes = new byte[size];
        new Random(seed).nextBytes(bytes);
        return bytes;
    }

    private static byte[] readAll(InputStream body) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[64 * 1024];
        int n;
        while ((n = body.read(buffer)) != -1) out.write(buffer, 0, n);
        return out.toByteArray();
    }

    private static void readExactly(InputStream body, int count) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        int got = 0;
        while (got < count) {
            int n = body.read(buffer, 0, Math.min(buffer.length, count - got));
            if (n == -1) throw new EOFException("stream ended after " + got + " of " + count + " bytes");
            got += n;
        }
    }

    /**
     * The page, on its own thread, the way the WebView delivers span bytes.
     * {@code emit} runs on the handler thread that is about to wait.
     */
    private static final class Page extends SandboxArtifactsPlugin {
        final Map<String, byte[]> files = new ConcurrentHashMap<>();
        final AtomicReference<Throwable> responderFailure = new AtomicReference<>();
        private final List<SpanRequest> requests = Collections.synchronizedList(new ArrayList<>());
        private final List<String> cancels = Collections.synchronizedList(new ArrayList<>());
        ArtifactSchemeHandler handler;
        /** Later spans are recorded and left unanswered, counting this latch down. */
        volatile CountDownLatch heldLaterSpans;
        /** Later spans are answered unavailable instead of with bytes. */
        volatile boolean unavailableLaterSpans;
        /** The identity every span carries; {@code null} sends none. */
        volatile String representationId = REPRESENTATION;
        /** When set, spans after the first carry this identity instead. */
        volatile String laterRepresentationId;
        private final List<String> identities = Collections.synchronizedList(new ArrayList<>());

        @Override
        boolean isReady() {
            return true;
        }

        @Override
        void emit(String event, JSObject data) {
            if ("cancel".equals(event)) {
                cancels.add(data.getString("requestId"));
                return;
            }
            SpanRequest span = SpanRequest.read(data);
            requests.add(span);
            if (span.offset > 0 && heldLaterSpans != null) {
                heldLaterSpans.countDown();
                return;
            }
            Thread responder = new Thread(() -> answer(span), "artifact-page");
            responder.setDaemon(true);
            responder.start();
        }

        List<SpanRequest> spans() {
            synchronized (requests) {
                return new ArrayList<>(requests);
            }
        }

        /** The distinct identities answered, in first-seen order. */
        List<String> answeredIdentities() {
            synchronized (identities) {
                return new ArrayList<>(new java.util.LinkedHashSet<>(identities));
            }
        }

        List<String> cancels() {
            synchronized (cancels) {
                return new ArrayList<>(cancels);
            }
        }

        private void answer(SpanRequest span) {
            try {
                JSObject data = new JSObject();
                data.put("requestId", span.requestId);
                if (span.offset > 0 && unavailableLaterSpans) {
                    data.put("kind", "unavailable");
                } else {
                    byte[] file = files.get(span.path);
                    int from = (int) span.offset;
                    int to = (int) Math.min(file.length, span.offset + span.length);
                    data.put("kind", "bytes");
                    data.put("offset", span.offset);
                    data.put("totalBytes", (long) file.length);
                    data.put("mediaType", MEDIA_TYPE);
                    String identity = span.offset > 0 && laterRepresentationId != null
                        ? laterRepresentationId : representationId;
                    if (identity != null) data.put("representationId", identity);
                    identities.add(identity);
                    data.put("base64", Base64.encodeToString(Arrays.copyOfRange(file, from, to), Base64.NO_WRAP));
                }
                handler.respond(new PluginCall(null, "SandboxArtifacts", span.requestId, "respond", data));
            } catch (RuntimeException error) {
                responderFailure.set(error);
            }
        }
    }

    private static final class SpanRequest {
        final String requestId;
        final String path;
        final long offset;
        final int length;

        SpanRequest(String requestId, String path, long offset, int length) {
            this.requestId = requestId;
            this.path = path;
            this.offset = offset;
            this.length = length;
        }

        static SpanRequest read(JSObject data) {
            try {
                return new SpanRequest(
                    data.getString("requestId"),
                    data.getString("path"),
                    data.getLong("offset"),
                    data.getInt("length"));
            } catch (JSONException error) {
                throw new IllegalStateException(error);
            }
        }
    }

    private static final class FileRequest implements WebResourceRequest {
        private final Uri url;

        FileRequest(String path) {
            url = Uri.parse("https://artifact-a1--m1.traycer-artifact.invalid/" + path);
        }

        @Override public Uri getUrl() { return url; }
        @Override public boolean isForMainFrame() { return false; }
        @Override public boolean isRedirect() { return false; }
        @Override public boolean hasGesture() { return false; }
        @Override public String getMethod() { return "GET"; }
        @Override public Map<String, String> getRequestHeaders() { return Collections.emptyMap(); }
    }
}
