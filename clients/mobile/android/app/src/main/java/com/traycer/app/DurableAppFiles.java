package com.traycer.app;

import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import java.io.File;
import java.io.FileDescriptor;
import java.io.IOException;
import java.nio.file.Files;

/** The directory update must reach storage before a security state is acknowledged. */
final class DurableAppFiles {
    interface DirectorySync {
        void sync(File file) throws IOException;
    }

    static DirectorySync directorySync = DurableAppFiles::syncDirectory;

    private DurableAppFiles() {}

    static void syncParent(File file) throws IOException {
        directorySync.sync(file);
    }

    static void syncDirectory(File file) throws IOException {
        File parent = file.getParentFile();
        if (parent == null) throw new IOException("missing storage directory");
        FileDescriptor directory = null;
        try {
            directory = Os.open(parent.getAbsolutePath(), OsConstants.O_RDONLY, 0);
            Os.fsync(directory);
        } catch (ErrnoException error) {
            throw new IOException("storage directory sync failed", error);
        } finally {
            if (directory != null) {
                try { Os.close(directory); } catch (ErrnoException error) { throw new IOException("storage directory close failed", error); }
            }
        }
    }

    static boolean absent(File file) {
        return Files.notExists(file.toPath()) &&
            Files.notExists(new File(file.getPath() + ".bak").toPath()) &&
            Files.notExists(new File(file.getPath() + ".new").toPath());
    }

    static boolean erase(File file) {
        try {
            File parent = file.getParentFile();
            if (parent == null) return false;
            if (Files.notExists(parent.toPath())) return true;
            Files.deleteIfExists(file.toPath());
            Files.deleteIfExists(new File(file.getPath() + ".bak").toPath());
            Files.deleteIfExists(new File(file.getPath() + ".new").toPath());
            syncParent(file);
            return absent(file);
        } catch (IOException | SecurityException error) {
            return false;
        }
    }
}
