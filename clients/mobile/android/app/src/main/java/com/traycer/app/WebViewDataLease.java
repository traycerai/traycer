package com.traycer.app;

import android.content.Context;
import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.channels.FileLock;
import java.nio.channels.OverlappingFileLockException;

/** A process holds its lease until it exits, including after its WebView is destroyed. */
final class WebViewDataLease implements Closeable {
    private final RandomAccessFile file;
    private final FileLock lock;

    private WebViewDataLease(RandomAccessFile file, FileLock lock) {
        this.file = file;
        this.lock = lock;
    }

    static WebViewDataLease tryAcquire(Context context, String name) {
        RandomAccessFile file = null;
        try {
            file = new RandomAccessFile(new File(context.getNoBackupFilesDir(), "webview-" + name + ".lock"), "rw");
            FileLock lock = file.getChannel().tryLock();
            if (lock != null) return new WebViewDataLease(file, lock);
        } catch (IOException | OverlappingFileLockException | SecurityException error) {
            // Refuse access if ownership cannot be proved.
        }
        if (file != null) {
            try { file.close(); } catch (IOException ignored) {}
        }
        return null;
    }

    @Override
    public void close() throws IOException {
        try { lock.release(); } finally { file.close(); }
    }
}
