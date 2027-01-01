/**
 * A save that the caller stopped admitting: once the bytes are prepared or the
 * picker answers, the caller's check runs again, and a lost admission hands
 * nothing to the shell and writes nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IFileSaveHost } from "@traycer-clients/shared/platform/runner-host";
import {
  downloadBlobToDeviceWithAdmission,
  saveBlobToDiskWithAdmission,
} from "@/lib/files/save-blob-to-disk";

const LOST = "The export was interrupted.";

interface Admission {
  readonly signal: AbortSignal;
  readonly check: () => void;
  readonly lose: () => void;
}

function admission(): Admission {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    check: () => {
      if (controller.signal.aborted) throw new Error(LOST);
    },
    lose: () => controller.abort(new Error(LOST)),
  };
}

function shellHost(): { host: IFileSaveHost; saves: unknown[] } {
  const saves: unknown[] = [];
  const host: IFileSaveHost = {
    saveFile: (request) => {
      saves.push(request);
      return Promise.resolve({ name: request.name, path: null });
    },
    openSavedFile: null,
    downloadFile: null,
    saveRoute: "download",
    downloadUrl: null,
  };
  return { host, saves };
}

/** A shell that downloads straight into the device's storage. */
function downloadingHost(): { host: IFileSaveHost; downloads: unknown[] } {
  const downloads: unknown[] = [];
  const host: IFileSaveHost = {
    saveFile: () => Promise.resolve(null),
    openSavedFile: null,
    downloadFile: (request) => {
      downloads.push(request);
      return Promise.resolve({ name: request.name, path: null });
    },
    saveRoute: "share",
    downloadUrl: null,
  };
  return { host, downloads };
}

function installPicker(picker: unknown): void {
  Object.defineProperty(window, "showSaveFilePicker", {
    configurable: true,
    writable: true,
    value: picker,
  });
}

afterEach(() => {
  Reflect.deleteProperty(window, "showSaveFilePicker");
});

describe("saveBlobToDiskWithAdmission", () => {
  it("hands the shell nothing when admission is lost while the bytes are being prepared", async () => {
    const { host, saves } = shellHost();
    const gate = Promise.withResolvers<ArrayBuffer>();
    const blob = new Blob(["zip"], { type: "application/zip" });
    vi.spyOn(blob, "arrayBuffer").mockReturnValue(gate.promise);
    const held = admission();

    const result = saveBlobToDiskWithAdmission(blob, "Epic.zip", host, held);
    held.lose();
    gate.resolve(new ArrayBuffer(3));

    await expect(result).rejects.toThrow(LOST);
    expect(saves).toEqual([]);
  });

  it("hands the shell the file when admission holds to the end", async () => {
    const { host, saves } = shellHost();
    const blob = new Blob(["zip"], { type: "application/zip" });

    const saved = await saveBlobToDiskWithAdmission(
      blob,
      "Epic.zip",
      host,
      admission(),
    );

    expect(saved).toEqual({ name: "Epic.zip", path: null });
    expect(saves).toHaveLength(1);
  });

  it("passes the viewer guard to the native writer when requested", async () => {
    const { host, saves } = shellHost();
    const blob = new Blob(["zip"], { type: "application/zip" });

    const viewer = { userId: "export-owner", isCurrent: () => true };
    await saveBlobToDiskWithAdmission(blob, "Epic.zip", host, {
      ...admission(),
      viewer,
    });

    expect(saves).toEqual([
      {
        name: "Epic.zip",
        type: "application/zip",
        bytes: await blob.arrayBuffer(),
        viewer,
      },
    ]);
  });

  it("opens no writable and writes nothing when admission is lost while the picker is open", async () => {
    const picker = Promise.withResolvers<{
      name: string;
      createWritable: () => Promise<never>;
    }>();
    const opened = Promise.withResolvers<void>();
    const createWritable = vi.fn<() => Promise<never>>();
    installPicker(() => {
      opened.resolve();
      return picker.promise;
    });
    const held = admission();

    const result = saveBlobToDiskWithAdmission(
      new Blob(["zip"]),
      "Epic.zip",
      null,
      held,
    );
    await opened.promise;
    held.lose();
    picker.resolve({ name: "Epic.zip", createWritable });

    await expect(result).rejects.toThrow(LOST);
    expect(createWritable).not.toHaveBeenCalled();
  });

  it("aborts the open writable and never writes when admission is lost after createWritable was called", async () => {
    const writable = {
      write: vi.fn(() => Promise.resolve()),
      close: vi.fn(() => Promise.resolve()),
      abort: vi.fn(() => Promise.resolve()),
    };
    const pending = Promise.withResolvers<typeof writable>();
    const requested = Promise.withResolvers<void>();
    installPicker(() =>
      Promise.resolve({
        name: "Epic.zip",
        createWritable: () => {
          requested.resolve();
          return pending.promise;
        },
      }),
    );
    const held = admission();

    const result = saveBlobToDiskWithAdmission(
      new Blob(["zip"]),
      "Epic.zip",
      null,
      held,
    );
    await requested.promise;
    held.lose();
    pending.resolve(writable);

    await expect(result).rejects.toThrow(LOST);
    expect(writable.abort).toHaveBeenCalled();
    expect(writable.write).not.toHaveBeenCalled();
    expect(writable.close).not.toHaveBeenCalled();
  });

  it("aborts the writable before an in-flight write is released, and never closes it", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const writable = {
      write: vi.fn(() => {
        started.resolve();
        return release.promise;
      }),
      close: vi.fn(() => Promise.resolve()),
      abort: vi.fn(() => Promise.resolve()),
    };
    installPicker(() =>
      Promise.resolve({
        name: "Epic.zip",
        createWritable: () => Promise.resolve(writable),
      }),
    );
    const held = admission();

    const result = saveBlobToDiskWithAdmission(
      new Blob(["zip"]),
      "Epic.zip",
      null,
      held,
    );
    await started.promise;
    held.lose();

    expect(writable.abort).toHaveBeenCalledTimes(1);
    release.resolve();
    await expect(result).rejects.toThrow(LOST);
    expect(writable.close).not.toHaveBeenCalled();
  });

  it("never turns a lost admission into a browser download when the held picker then fails", async () => {
    const picker = Promise.withResolvers<never>();
    const opened = Promise.withResolvers<void>();
    installPicker(() => {
      opened.resolve();
      return picker.promise;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
    const held = admission();

    const result = saveBlobToDiskWithAdmission(
      new Blob(["zip"]),
      "Epic.zip",
      null,
      held,
    );
    await opened.promise;
    held.lose();
    picker.reject(new Error("the picker failed"));

    await expect(result).rejects.toThrow(LOST);
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });
});

describe("downloadBlobToDeviceWithAdmission", () => {
  it("hands the shell's download nothing when admission is lost while the bytes are being prepared", async () => {
    const { host, downloads } = downloadingHost();
    const gate = Promise.withResolvers<ArrayBuffer>();
    const blob = new Blob(["zip"], { type: "application/zip" });
    vi.spyOn(blob, "arrayBuffer").mockReturnValue(gate.promise);
    const held = admission();

    const result = downloadBlobToDeviceWithAdmission(
      blob,
      "Epic.zip",
      host,
      held,
    );
    held.lose();
    gate.resolve(new ArrayBuffer(3));

    await expect(result).rejects.toThrow(LOST);
    expect(downloads).toEqual([]);
  });

  it("hands the shell's download the file once when admission holds to the end", async () => {
    const { host, downloads } = downloadingHost();
    const blob = new Blob(["zip"], { type: "application/zip" });

    const saved = await downloadBlobToDeviceWithAdmission(
      blob,
      "Epic.zip",
      host,
      admission(),
    );

    expect(saved).toEqual({ name: "Epic.zip", path: null });
    expect(downloads).toHaveLength(1);
  });

  it("carries the admission to the delegated save on a shell with no direct download, so a loss while the bytes are prepared hands it nothing", async () => {
    const { host, saves } = shellHost();
    const gate = Promise.withResolvers<ArrayBuffer>();
    const blob = new Blob(["zip"], { type: "application/zip" });
    vi.spyOn(blob, "arrayBuffer").mockReturnValue(gate.promise);
    const held = admission();

    const result = downloadBlobToDeviceWithAdmission(
      blob,
      "Epic.zip",
      host,
      held,
    );
    held.lose();
    gate.resolve(new ArrayBuffer(3));

    await expect(result).rejects.toThrow(LOST);
    expect(saves).toEqual([]);
  });
});
