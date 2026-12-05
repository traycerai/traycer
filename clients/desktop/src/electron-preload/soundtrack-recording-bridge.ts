import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
  RunnerHostSync,
} from "../ipc-contracts/ipc-channels";
import type {
  SoundtrackRecordingBridge,
  SoundtrackRecordingOpenResult,
  SoundtrackRecordingWriteResult,
} from "../ipc-contracts/soundtrack-recording-types";
import { subscribe } from "./subscribe";
import { readSyncBoolean } from "./sync-bootstrap";

/**
 * The `soundtrackRecording` member: null where main says this build cannot
 * record, which is every build but dev and staging. The renderer hands over a
 * quality and bytes, never a path.
 */
export function buildSoundtrackRecordingBridge(): SoundtrackRecordingBridge | null {
  if (!readSyncBoolean(RunnerHostSync.soundtrackRecordingAvailable, false)) {
    return null;
  }
  return {
    open: (quality) =>
      invokeRunnerHost(RunnerHostInvoke.openSoundtrackRecording, {
        quality,
      }) as Promise<SoundtrackRecordingOpenResult>,
    append: (recordingId, file, bytes) =>
      invokeRunnerHost(
        RunnerHostInvoke.appendSoundtrackRecording,
        recordingId,
        file,
        bytes,
      ) as Promise<SoundtrackRecordingWriteResult>,
    close: (recordingId, audioHeader) =>
      invokeRunnerHost(
        RunnerHostInvoke.closeSoundtrackRecording,
        recordingId,
        audioHeader,
      ) as Promise<SoundtrackRecordingWriteResult>,
    reveal: (recordingId) =>
      invokeRunnerHost(
        RunnerHostInvoke.revealSoundtrackRecording,
        recordingId,
      ) as Promise<boolean>,
    onFinishRequested: (listener) => {
      const subscription = subscribe<null>(
        RunnerHostEvent.soundtrackRecordingFinish,
        () => {
          listener();
        },
      );
      return () => {
        subscription.dispose();
      };
    },
  };
}
