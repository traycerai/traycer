import { invokeRunnerHost } from "./runner-host-invoke";
import type { FileSaveRequest } from "../ipc-contracts/platform-types";
import { ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  FileDownloadUrlInput,
  FileSaveInput,
  FileSaveResult,
} from "../ipc-contracts/platform-types";

export interface FileDropWriteTemporaryInput {
  readonly name: string;
  readonly type: string;
  readonly bytes: ArrayBuffer;
}

export interface FileDropsBridgeSurface {
  getPathForFile(file: File): string;
  writeTemporaryFile(input: FileDropWriteTemporaryInput): Promise<string>;
  copyTemporaryFiles(paths: readonly string[]): Promise<readonly string[]>;
  readNativeClipboardFilePaths(): Promise<readonly string[]>;
  saveFile(input: FileSaveRequest): Promise<FileSaveResult | null>;
  /** Open a file a prior `saveFile` wrote, with the OS default application. */
  openSavedFile(path: string): Promise<void>;
  /** Download an https URL natively into a file the user names. */
  downloadUrl(input: FileDownloadUrlInput): Promise<FileSaveResult | null>;
}

export const NATIVE_CLIPBOARD_PASTE_WINDOW_MS = 2_000;

export interface TrustedPasteEvent {
  readonly isTrusted: boolean;
}

export interface NativeClipboardReadGate {
  readonly observePaste: (event: TrustedPasteEvent) => void;
  readonly allowsRead: () => boolean;
}

export function createNativeClipboardReadGate(
  now: () => number,
): NativeClipboardReadGate {
  let lastTrustedPasteAt: number | null = null;
  return {
    observePaste: (event) => {
      if (!event.isTrusted) return;
      lastTrustedPasteAt = now();
    },
    allowsRead: () => {
      if (lastTrustedPasteAt === null) return false;
      const elapsed = now() - lastTrustedPasteAt;
      return elapsed >= 0 && elapsed <= NATIVE_CLIPBOARD_PASTE_WINDOW_MS;
    },
  };
}

export function buildFileDropsBridge(
  nativeClipboardReadGate: NativeClipboardReadGate,
): FileDropsBridgeSurface {
  return {
    getPathForFile: (file) => webUtils.getPathForFile(file),
    writeTemporaryFile: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.fileDropWriteTemporary,
        input,
      ) as Promise<string>,
    copyTemporaryFiles: (paths) =>
      invokeRunnerHost(
        RunnerHostInvoke.fileDropCopyTemporary,
        paths,
      ) as Promise<readonly string[]>,
    readNativeClipboardFilePaths: () =>
      nativeClipboardReadGate.allowsRead()
        ? (invokeRunnerHost(
            RunnerHostInvoke.fileDropReadNativeClipboardPaths,
          ) as Promise<readonly string[]>)
        : Promise.resolve([]),
    saveFile: async ({ viewer, ...file }) => {
      if (viewer === undefined)
        return invokeRunnerHost<FileSaveResult | null>(
          RunnerHostInvoke.fileSave,
          file,
        );
      if (viewer.userId === null) return null;
      const requestId = crypto.randomUUID();
      const respond = (_event: IpcRendererEvent, request: unknown): void => {
        if (request !== requestId) return;
        void invokeRunnerHost(
          RunnerHostInvoke.fileSaveViewerResponse,
          requestId,
          viewer.isCurrent(),
        ).catch(() => undefined);
      };
      const input: FileSaveInput = {
        ...file,
        viewer: { userId: viewer.userId, requestId },
      };
      ipcRenderer.on(RunnerHostEvent.confirmFileSaveViewer, respond);
      try {
        return await invokeRunnerHost<FileSaveResult | null>(
          RunnerHostInvoke.fileSave,
          input,
        );
      } finally {
        ipcRenderer.removeListener(
          RunnerHostEvent.confirmFileSaveViewer,
          respond,
        );
      }
    },
    openSavedFile: (path) =>
      invokeRunnerHost(RunnerHostInvoke.fileOpenSaved, path) as Promise<void>,
    downloadUrl: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.fileDownloadUrl,
        input,
      ) as Promise<FileSaveResult | null>,
  };
}
