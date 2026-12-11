import { invokeRunnerHost } from "./runner-host-invoke";
import { ipcRenderer, webUtils } from "electron";
import { RunnerHostInvoke } from "../ipc-contracts/ipc-channels";
import type {
  FileDownloadUrlInput,
  FileSaveInput,
  FileSaveResult,
  LocalPathSaveChooseInput,
  LocalPathSaveCommitInput,
  LocalPathSaveDiscardInput,
  LocalPathSaveTargetResult,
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
  saveFile(input: FileSaveInput): Promise<FileSaveResult | null>;
  /** Open a file a prior `saveFile` wrote, with the OS default application. */
  openSavedFile(path: string): Promise<void>;
  /** Download an https URL natively into a file the user names. */
  downloadUrl(input: FileDownloadUrlInput): Promise<FileSaveResult | null>;
  /** Ask where a staged item should be kept; `null` when dismissed. */
  chooseLocalPathSaveTarget(
    input: LocalPathSaveChooseInput,
  ): Promise<LocalPathSaveTargetResult | null>;
  /** Move a staged item to the location picked for `targetId`. */
  commitLocalPathSave(input: LocalPathSaveCommitInput): Promise<FileSaveResult>;
  /** Give a picked location up and remove what was staged for it. */
  discardLocalPathSave(input: LocalPathSaveDiscardInput): Promise<void>;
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
    saveFile: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.fileSave,
        input,
      ) as Promise<FileSaveResult | null>,
    openSavedFile: (path) =>
      invokeRunnerHost(RunnerHostInvoke.fileOpenSaved, path) as Promise<void>,
    downloadUrl: (input) =>
      invokeRunnerHost(
        RunnerHostInvoke.fileDownloadUrl,
        input,
      ) as Promise<FileSaveResult | null>,
    chooseLocalPathSaveTarget: (input) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.fileLocalPathSaveChoose,
        input,
      ) as Promise<LocalPathSaveTargetResult | null>,
    commitLocalPathSave: (input) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.fileLocalPathSaveCommit,
        input,
      ) as Promise<FileSaveResult>,
    discardLocalPathSave: (input) =>
      ipcRenderer.invoke(
        RunnerHostInvoke.fileLocalPathSaveDiscard,
        input,
      ) as Promise<void>,
  };
}
