package com.traycer.app;

import android.util.Base64;
import android.util.Log;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The in-app proxy one opened host page talks through. It listens on a random
 * loopback port and admits only the web view that holds its credentials: every
 * request must carry them in Proxy-Authorization, and a connection without them
 * gets a 407 and is closed. It forwards only loopback authorities (any port);
 * anything else is refused. Each admitted connection becomes one
 * {@link Connection} to one target, whose bytes the plugin carries to the host
 * over a tunnel stream.
 */
final class HostPageProxy {
    static final String TAG = "HostPageView";
    /**
     * What the host page view sends through this proxy, as WebView bypass rules
     * under reverse bypass ({@code HostPageActivity}): this computer's loopback
     * names, and the unspecified addresses a server listening on every interface
     * prints, which the host dials on its own loopback. {@link Target#isLoopback}
     * admits the same hosts ({@code HostPageProxyTest} keeps the two in step);
     * everything else goes direct.
     */
    static final List<String> PROXIED_HOST_RULES = Collections.unmodifiableList(Arrays.asList(
        "localhost", "*.localhost", "127.0.0.1", "[::1]", "0.0.0.0", "[::]"));
    private static final int MAX_HEAD_BYTES = 64 * 1024;
    private static final int MAX_CHUNK_LINE_BYTES = 8192;
    private static final int HEAD_TIMEOUT_MS = 15_000;
    /** A connection must have sent its whole first head by then, however slowly. */
    private static final int HEAD_DEADLINE_MS = 15_000;
    /** Connections still sending their first head, before credentials are checked. */
    private static final int MAX_ADMITTING = 16;
    /** One slice handed to the bridge; below the tunnel's data-frame limit. */
    static final int SLICE_BYTES = 16 * 1024;
    /** Slices handed to the bridge and not yet acknowledged, per connection. */
    static final int BRIDGE_WINDOW = 8;

    interface Listener {
        /** A connection passed authorization and names the opened target. */
        void onConnection(Connection connection);
    }

    interface ConnectionEvents {
        void onData(Connection connection, byte[] bytes, int length);
        void onEnd(Connection connection);
        void onClosed(Connection connection, boolean orderly);
    }

    private final ServerSocket server;
    private final String expectedAuthorization;
    private final String realm;
    private final Listener listener;
    private final ConnectionEvents events;
    private final AtomicBoolean closed = new AtomicBoolean(false);
    /** Process-wide, so a connection id never repeats across views. */
    private static final AtomicInteger nextConnection = new AtomicInteger(1);
    private final List<Connection> connections = new ArrayList<>();
    private final ExecutorService headReaders = Executors.newCachedThreadPool();
    private final ScheduledThreadPoolExecutor headDeadlines = newDeadlineExecutor();
    /** Accepted sockets whose first head is not read yet, each with its deadline. */
    private final Map<Socket, ScheduledFuture<?>> admitting = new HashMap<>();
    private final String user;
    private final String password;

    HostPageProxy(Listener listener, ConnectionEvents events) throws IOException {
        this.listener = listener;
        this.events = events;
        this.user = randomToken(16);
        this.password = randomToken(32);
        this.realm = "traycer-" + randomToken(8);
        String pair = user + ":" + password;
        this.expectedAuthorization =
            "Basic " + Base64.encodeToString(pair.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
        this.server = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
        Thread acceptor = new Thread(this::acceptLoop, "host-page-proxy-accept");
        acceptor.setDaemon(true);
        acceptor.start();
    }

    int port() {
        return server.getLocalPort();
    }

    String realm() {
        return realm;
    }

    String user() {
        return user;
    }

    String password() {
        return password;
    }

    /** Closes the listener, every connection it admitted and every one still sending its head. Idempotent. */
    void close() {
        if (!closed.compareAndSet(false, true)) return;
        try {
            server.close();
        } catch (IOException ignored) {
            // Closing; nothing to report.
        }
        List<Socket> pending;
        synchronized (admitting) {
            pending = new ArrayList<>(admitting.keySet());
            admitting.clear();
        }
        for (Socket socket : pending) closeQuietly(socket);
        headDeadlines.shutdownNow();
        List<Connection> open;
        synchronized (connections) {
            open = new ArrayList<>(connections);
            connections.clear();
        }
        for (Connection connection : open) connection.reset();
        headReaders.shutdownNow();
    }

    private void acceptLoop() {
        while (!closed.get()) {
            Socket socket;
            try {
                socket = server.accept();
            } catch (IOException e) {
                return;
            }
            try {
                synchronized (admitting) {
                    if (closed.get() || admitting.size() >= MAX_ADMITTING) {
                        closeQuietly(socket);
                        continue;
                    }
                    // Closing the socket ends a read the per-read timeout would let drag on.
                    admitting.put(socket, headDeadlines.schedule(() -> {
                        if (endAdmission(socket)) closeQuietly(socket);
                    }, HEAD_DEADLINE_MS, TimeUnit.MILLISECONDS));
                }
                headReaders.execute(() -> admit(socket));
            } catch (RuntimeException e) {
                endAdmission(socket);
                closeQuietly(socket);
            }
        }
    }

    /** A settled admission's deadline leaves the queue when it is cancelled. */
    private static ScheduledThreadPoolExecutor newDeadlineExecutor() {
        ScheduledThreadPoolExecutor executor = new ScheduledThreadPoolExecutor(1);
        executor.setRemoveOnCancelPolicy(true);
        return executor;
    }

    /** Whether {@code socket} was still being admitted; it no longer is. */
    private boolean endAdmission(Socket socket) {
        ScheduledFuture<?> deadline;
        synchronized (admitting) {
            deadline = admitting.remove(socket);
        }
        if (deadline == null) return false;
        deadline.cancel(false);
        return true;
    }

    private void admit(Socket socket) {
        try {
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(HEAD_TIMEOUT_MS);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream(), SLICE_BYTES);
            RequestHead head = RequestHead.read(in);
            if (!endAdmission(socket) || head == null) {
                closeQuietly(socket);
                return;
            }
            if (!authorized(head)) {
                Log.d(TAG, "proxy: refused a connection without this view's credentials");
                respondAndClose(
                    socket,
                    "407 Proxy Authentication Required",
                    "Proxy-Authenticate: Basic realm=\"" + realm + "\"\r\n");
                return;
            }
            Target target = head.target();
            if (target == null || !target.isLoopback()) {
                Log.d(TAG, "proxy: refused a request for a non-loopback target");
                respondAndClose(socket, "403 Forbidden", "");
                return;
            }
            socket.setSoTimeout(0);
            Connection connection = new Connection(
                nextConnection.getAndIncrement(), socket, in, head, target);
            synchronized (connections) {
                if (closed.get()) {
                    connection.reset();
                    return;
                }
                connections.add(connection);
            }
            listener.onConnection(connection);
        } catch (IOException e) {
            endAdmission(socket);
            closeQuietly(socket);
        }
    }

    private boolean authorized(RequestHead head) {
        String value = head.header("proxy-authorization");
        if (value == null) return false;
        return MessageDigest.isEqual(
            value.trim().getBytes(StandardCharsets.UTF_8),
            expectedAuthorization.getBytes(StandardCharsets.UTF_8));
    }

    private static void respondAndClose(Socket socket, String status, String extraHeaders) {
        try {
            OutputStream out = socket.getOutputStream();
            String response = "HTTP/1.1 " + status + "\r\n" + extraHeaders
                + "Content-Length: 0\r\nConnection: close\r\n\r\n";
            out.write(response.getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
        } catch (IOException ignored) {
            // The peer went away; closing either way.
        }
        closeQuietly(socket);
    }

    static void closeQuietly(Socket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
            // Closing; nothing to report.
        }
    }

    private static String randomToken(int bytes) {
        byte[] raw = new byte[bytes];
        new SecureRandom().nextBytes(raw);
        StringBuilder out = new StringBuilder(bytes * 2);
        for (byte b : raw) out.append(String.format(Locale.ROOT, "%02x", b));
        return out.toString();
    }

    private void forget(Connection connection) {
        synchronized (connections) {
            connections.remove(connection);
        }
    }

    /** host and port a request names, lower-cased host with IPv6 brackets kept. */
    static final class Target {
        final String host;
        final int port;

        Target(String host, int port) {
            this.host = host;
            this.port = port;
        }

        boolean isLoopback() {
            return host.equals("localhost") || host.endsWith(".localhost")
                || host.equals("127.0.0.1") || host.equals("[::1]")
                || host.equals("0.0.0.0") || host.equals("[::]");
        }

        boolean sameAs(Target other) {
            return other != null && host.equals(other.host) && port == other.port;
        }

        static Target parseAuthority(String authority, int defaultPort) {
            String host;
            String portText = null;
            if (authority.startsWith("[")) {
                int close = authority.indexOf(']');
                if (close < 0) return null;
                host = authority.substring(0, close + 1);
                if (close + 1 < authority.length()) {
                    if (authority.charAt(close + 1) != ':') return null;
                    portText = authority.substring(close + 2);
                }
            } else {
                int colon = authority.lastIndexOf(':');
                if (colon >= 0) {
                    host = authority.substring(0, colon);
                    portText = authority.substring(colon + 1);
                } else {
                    host = authority;
                }
            }
            int port = defaultPort;
            if (portText != null) {
                try {
                    port = Integer.parseInt(portText);
                } catch (NumberFormatException e) {
                    return null;
                }
            }
            if (host.isEmpty() || port <= 0 || port > 65535) return null;
            return new Target(host.toLowerCase(Locale.ROOT), port);
        }
    }

    /** One HTTP request head as the web view sent it to the proxy. */
    static final class RequestHead {
        final String method;
        final String requestTarget;
        final String version;
        final List<String[]> headers;

        private RequestHead(String method, String requestTarget, String version, List<String[]> headers) {
            this.method = method;
            this.requestTarget = requestTarget;
            this.version = version;
            this.headers = headers;
        }

        /** null at a clean end of stream before any byte of a head. */
        static RequestHead read(InputStream in) throws IOException {
            ByteArrayOutputStream raw = new ByteArrayOutputStream(1024);
            int matched = 0;
            while (matched < 4) {
                int b = in.read();
                if (b < 0) {
                    if (raw.size() == 0) return null;
                    throw new IOException("request head cut short");
                }
                raw.write(b);
                if (raw.size() > MAX_HEAD_BYTES) throw new IOException("request head too large");
                matched = (b == '\r' && (matched == 0 || matched == 2)) || (b == '\n' && (matched == 1 || matched == 3))
                    ? matched + 1
                    : (b == '\r' ? 1 : 0);
            }
            String text = new String(raw.toByteArray(), StandardCharsets.ISO_8859_1);
            String[] lines = text.split("\r\n", -1);
            String[] requestLine = lines[0].split(" ");
            if (requestLine.length != 3) throw new IOException("malformed request line");
            List<String[]> headers = new ArrayList<>();
            for (int i = 1; i < lines.length; i++) {
                String line = lines[i];
                if (line.isEmpty()) continue;
                int colon = line.indexOf(':');
                if (colon <= 0) throw new IOException("malformed header");
                headers.add(new String[] {line.substring(0, colon).trim(), line.substring(colon + 1).trim()});
            }
            return new RequestHead(requestLine[0], requestLine[1], requestLine[2], headers);
        }

        String header(String lowerName) {
            for (String[] header : headers) {
                if (header[0].toLowerCase(Locale.ROOT).equals(lowerName)) return header[1];
            }
            return null;
        }

        boolean isConnect() {
            return method.equalsIgnoreCase("CONNECT");
        }

        Target target() {
            if (isConnect()) return Target.parseAuthority(requestTarget, -1);
            String lower = requestTarget.toLowerCase(Locale.ROOT);
            if (!lower.startsWith("http://")) return null;
            int pathStart = requestTarget.indexOf('/', "http://".length());
            String authority = pathStart < 0
                ? requestTarget.substring("http://".length())
                : requestTarget.substring("http://".length(), pathStart);
            return Target.parseAuthority(authority, 80);
        }

        /** The head as the origin server must see it: origin-form, no proxy headers. */
        byte[] toOriginForm() {
            int pathStart = requestTarget.indexOf('/', "http://".length());
            String path = pathStart < 0 ? "/" : requestTarget.substring(pathStart);
            StringBuilder out = new StringBuilder(512);
            out.append(method).append(' ').append(path).append(' ').append(version).append("\r\n");
            for (String[] header : headers) {
                String name = header[0].toLowerCase(Locale.ROOT);
                if (name.equals("proxy-authorization") || name.equals("proxy-connection")) continue;
                out.append(header[0]).append(": ").append(header[1]).append("\r\n");
            }
            out.append("\r\n");
            return out.toString().getBytes(StandardCharsets.ISO_8859_1);
        }

        long contentLength() {
            String value = header("content-length");
            if (value == null) return 0;
            try {
                return Long.parseLong(value);
            } catch (NumberFormatException e) {
                return -1;
            }
        }

        boolean chunked() {
            String value = header("transfer-encoding");
            return value != null && value.toLowerCase(Locale.ROOT).contains("chunked");
        }

        boolean upgrades() {
            return header("upgrade") != null;
        }
    }

    /**
     * One admitted proxy connection. A CONNECT (a WebSocket, in practice) is
     * a raw byte pipe once accepted. A plain request is re-written to
     * origin-form one head at a time, so a kept-alive connection carries every
     * request it is reused for, all to the same target.
     */
    final class Connection {
        final int id;
        private final Socket socket;
        private final InputStream in;
        private final RequestHead firstHead;
        final Target target;
        private final boolean connect;
        private final ExecutorService writer = Executors.newSingleThreadExecutor();
        private final Object windowLock = new Object();
        /** Orders an EOF already being published before the terminal close event. */
        private final Object endEvents = new Object();
        private int unacknowledged = 0;
        private final AtomicBoolean started = new AtomicBoolean(false);
        private final AtomicBoolean finished = new AtomicBoolean(false);
        private volatile boolean inboundEnded = false;
        private volatile boolean outboundEnded = false;

        Connection(int id, Socket socket, InputStream in, RequestHead firstHead, Target target) {
            this.id = id;
            this.socket = socket;
            this.in = in;
            this.firstHead = firstHead;
            this.target = target;
            this.connect = firstHead.isConnect();
        }

        boolean isFinished() {
            return finished.get();
        }

        /** The tunnel to the host is open: answer a CONNECT and start reading. */
        void accept() {
            if (finished.get() || !started.compareAndSet(false, true)) return;
            Thread reader = new Thread(this::readLoop, "host-page-proxy-read-" + id);
            reader.setDaemon(true);
            if (connect) {
                try {
                    writer.execute(() -> {
                        try {
                            OutputStream out = socket.getOutputStream();
                            out.write("HTTP/1.1 200 Connection Established\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1));
                            out.flush();
                            reader.start();
                        } catch (IOException e) {
                            reset();
                        }
                    });
                } catch (RejectedExecutionException ignored) {
                    // Teardown shut down the writer after the finished check.
                }
            } else {
                reader.start();
            }
        }

        /** Bytes from the host; {@code done} runs once they are written to the web view's socket. */
        void write(byte[] bytes, Runnable done, Runnable failed) {
            try {
                writer.execute(() -> {
                    try {
                        OutputStream out = socket.getOutputStream();
                        out.write(bytes);
                        out.flush();
                        done.run();
                    } catch (IOException e) {
                        failed.run();
                        reset();
                    }
                });
            } catch (RejectedExecutionException e) {
                failed.run();
            }
        }

        /** The host half-closed. */
        void endOutbound() {
            try {
                writer.execute(() -> {
                    if (finished.get() || outboundEnded) return;
                    try {
                        socket.shutdownOutput();
                    } catch (IOException e) {
                        reset();
                        return;
                    }
                    outboundEnded = true;
                    if (inboundEnded) finish(true);
                });
            } catch (RejectedExecutionException ignored) {
                // Already finished.
            }
        }

        /** The bridge drained {@code slices} slices this side handed it. */
        void consumed(int slices) {
            synchronized (windowLock) {
                unacknowledged = Math.max(0, unacknowledged - slices);
                windowLock.notifyAll();
            }
        }

        void reset() {
            finish(false);
        }

        private void finish(boolean orderly) {
            synchronized (endEvents) {
                if (!finished.compareAndSet(false, true)) return;
                closeQuietly(socket);
                writer.shutdown();
                synchronized (windowLock) {
                    windowLock.notifyAll();
                }
                events.onClosed(this, orderly);
            }
            forget(this);
        }

        private void readLoop() {
            try {
                if (connect) {
                    pipeRaw();
                } else {
                    RequestHead head = firstHead;
                    while (head != null) {
                        emit(head.toOriginForm());
                        if (head.upgrades()) {
                            pipeRaw();
                            break;
                        }
                        if (head.chunked()) {
                            copyChunked();
                        } else {
                            long length = head.contentLength();
                            if (length < 0) throw new IOException("bad content length");
                            copyExactly(length);
                        }
                        head = RequestHead.read(in);
                        if (head == null) break;
                        if (!authorized(head)) throw new IOException("credentials changed mid-connection");
                        // One connection carries one target's stream. Closing a
                        // reused connection before any response byte makes
                        // Chromium retry the request on a fresh one.
                        if (!target.sameAs(head.target())) throw new IOException("target changed mid-connection");
                    }
                }
                synchronized (endEvents) {
                    if (finished.get()) return;
                    events.onEnd(this);
                    inboundEnded = true;
                }
                if (outboundEnded) finish(true);
            } catch (IOException | InterruptedException e) {
                reset();
            }
        }

        private void pipeRaw() throws IOException, InterruptedException {
            byte[] buffer = new byte[SLICE_BYTES];
            while (true) {
                int read = in.read(buffer);
                if (read < 0) return;
                emit(buffer, read);
            }
        }

        private void copyExactly(long length) throws IOException, InterruptedException {
            byte[] buffer = new byte[SLICE_BYTES];
            long left = length;
            while (left > 0) {
                int read = in.read(buffer, 0, (int) Math.min(buffer.length, left));
                if (read < 0) throw new IOException("request body cut short");
                emit(buffer, read);
                left -= read;
            }
        }

        private void copyChunked() throws IOException, InterruptedException {
            while (true) {
                String sizeLine = readLine();
                int semicolon = sizeLine.indexOf(';');
                String sizeText = (semicolon < 0 ? sizeLine : sizeLine.substring(0, semicolon)).trim();
                long size;
                try {
                    size = Long.parseLong(sizeText, 16);
                } catch (NumberFormatException e) {
                    throw new IOException("bad chunk size");
                }
                if (size < 0 || size > Long.MAX_VALUE - 2) throw new IOException("bad chunk size");
                emit((sizeLine + "\r\n").getBytes(StandardCharsets.ISO_8859_1));
                if (size == 0) {
                    while (true) {
                        String trailer = readLine();
                        emit((trailer + "\r\n").getBytes(StandardCharsets.ISO_8859_1));
                        if (trailer.isEmpty()) return;
                    }
                }
                copyExactly(size + 2);
            }
        }

        private String readLine() throws IOException {
            ByteArrayOutputStream line = new ByteArrayOutputStream(32);
            while (true) {
                int b = in.read();
                if (b < 0) throw new IOException("chunked body cut short");
                if (b == '\r') {
                    if (in.read() != '\n') throw new IOException("bad chunk line ending");
                    break;
                }
                if (b == '\n') throw new IOException("bad chunk line ending");
                if (line.size() == MAX_CHUNK_LINE_BYTES - 2) throw new IOException("chunk line too long");
                line.write(b);
            }
            return new String(line.toByteArray(), StandardCharsets.ISO_8859_1);
        }

        private void emit(byte[] bytes) throws InterruptedException {
            for (int offset = 0; offset < bytes.length; offset += SLICE_BYTES) {
                int length = Math.min(SLICE_BYTES, bytes.length - offset);
                byte[] slice = new byte[length];
                System.arraycopy(bytes, offset, slice, 0, length);
                emit(slice, length);
            }
        }

        private void emit(byte[] buffer, int length) throws InterruptedException {
            synchronized (windowLock) {
                while (unacknowledged >= BRIDGE_WINDOW && !finished.get()) windowLock.wait();
                if (finished.get()) throw new InterruptedException("connection finished");
                unacknowledged++;
            }
            events.onData(this, buffer, length);
        }
    }
}
