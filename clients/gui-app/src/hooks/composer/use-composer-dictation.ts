import { useEffect, useMemo, useRef, type RefObject } from "react";

import type { ComposerDictationControl } from "@/components/home/toolbar/composer-mic-button";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  useDictationAvailability,
  type DictationPreparingStatus,
} from "@/hooks/composer/use-dictation-availability";
import { useDictationHotkey } from "@/hooks/composer/use-dictation-hotkey";
import { hasPendingDictation } from "@/hooks/composer/use-send-once-ready";
import { useVoiceDictation } from "@/hooks/composer/use-voice-dictation";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useDictationInTask } from "@/lib/epics/writing-in-task";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { isWebApp } from "@/lib/mobile-app";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { createReportIssueDraftContext } from "@/lib/report-issue-draft-context";
import { captureDictationFailure } from "@/lib/report-issue-error-capture";

interface UseComposerDictationArgs {
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  /**
   * True when this composer is the focused/visible one - gates the global
   * dictation hotkey so two mounted composers don't both react to it.
   */
  readonly isActive: boolean;
}

export interface ComposerDictation {
  readonly dictationControl: ComposerDictationControl | null;
  readonly dictationPreparing: DictationPreparingStatus | null;
  /** A speech session can still write a transcript into this composer. */
  readonly dictationSessionOpen: boolean;
  /** Ends the session: no transcript of it is written any more. */
  readonly cancelDictation: () => void;
}

/**
 * Everything a composer needs for voice dictation: the recorder, error
 * toasts, on-device-model availability gating, and the tap/hold hotkey.
 * Shared by the chat composer and the landing composer.
 */
export function useComposerDictation(
  args: UseComposerDictationArgs,
): ComposerDictation {
  const voiceInputEnabled = useSettingsStore(
    (state) => state.voiceInputEnabled,
  );
  const voiceLanguage = useSettingsStore((state) => state.voiceLanguage);
  const dictation = useVoiceDictation({
    language: voiceLanguage,
    onText: (text) => {
      args.editorRef.current?.insertDictatedText(text);
    },
    draftIdentity: () => {
      const editor = args.editorRef.current;
      return editor === null
        ? { incarnation: null, generation: 0 }
        : {
            incarnation: editor.getEditorIncarnation(),
            generation: editor.draftGeneration(),
          };
    },
  });
  const dictationError = dictation.errorMessage;
  const dictationFailureClass = dictation.failureClass;
  const dictationPermissionDenied = dictation.permissionDenied;
  const runnerHost = useRunnerHost();
  useEffect(() => {
    if (dictationError === null) return;
    const permissionMessage =
      dictationFailureClass === "speech_recognition_denied"
        ? "Speech recognition permission was unavailable."
        : "Microphone permission was unavailable.";
    reportableErrorToast(
      dictationError,
      dictationPermissionDenied
        ? {
            description:
              dictationFailureClass === "speech_recognition_denied"
                ? "Enable speech recognition for Traycer, then try again."
                : "Enable microphone access for Traycer, then try again.",
            // A web page cannot open the browser's settings.
            action: isWebApp()
              ? undefined
              : {
                  label: "Open Settings",
                  onClick: () => {
                    void runnerHost.openMicrophoneSettings();
                  },
                },
          }
        : undefined,
      // `code` carries the failure class into the PUBLIC prefill: it is a fixed
      // app-defined identifier, so a filed issue names the failing path itself
      // (#945 and #1003 both arrived with nothing but the toast title). The
      // real error text stays in the private capture.
      createReportIssueDraftContext({
        title: "Dictation failed",
        message: dictationPermissionDenied ? permissionMessage : null,
        code: dictationFailureClass,
        source: "Dictation",
        capture:
          dictationFailureClass === null
            ? null
            : captureDictationFailure({
                failureClass: dictationFailureClass,
                message: dictationError,
              }),
      }),
    );
  }, [
    dictationError,
    dictationFailureClass,
    dictationPermissionDenied,
    runnerHost,
  ]);

  // Only offer dictation once the on-device model is installed - this also
  // self-heals a missing model and keeps the mic (and the OS permission prompt)
  // hidden where the engine/model isn't available. While it downloads, a
  // preparing indicator shows in the mic slot.
  const dictationAvailability = useDictationAvailability(
    voiceInputEnabled,
    voiceLanguage,
  );
  const dictationActive = dictationAvailability.ready;
  // If availability drops mid-session (model evicted / host swap), the mic +
  // stop UI disappear - cancel so the OS mic isn't left open with no affordance.
  const dictationState = dictation.state;
  const cancelDictationRef = useRef(dictation.cancel);
  useEffect(() => {
    cancelDictationRef.current = dictation.cancel;
  }, [dictation.cancel]);
  useEffect(() => {
    if (
      !dictationActive &&
      dictationState !== "idle" &&
      dictationState !== "error"
    ) {
      cancelDictationRef.current();
    }
  }, [dictationActive, dictationState]);

  const dictationControl = useMemo<ComposerDictationControl | null>(
    () =>
      dictationActive
        ? {
            state: dictation.state,
            onToggle: dictation.toggle,
            onStop: dictation.stop,
            onCancel: dictation.cancel,
            getStream: dictation.getStream,
          }
        : null,
    [
      dictationActive,
      dictation.state,
      dictation.toggle,
      dictation.stop,
      dictation.cancel,
      dictation.getStream,
    ],
  );
  useDictationHotkey({
    enabled: dictationActive && args.isActive,
    state: dictation.state,
    start: dictation.start,
    stop: dictation.stop,
    cancel: dictation.cancel,
  });

  useDictationInTask(
    useMaybeOpenEpicHandle()?.epicId ?? null,
    hasPendingDictation({
      dictationControl,
      dictationSessionOpen: dictation.sessionOpen,
    }),
  );

  return {
    dictationControl,
    dictationPreparing: dictationAvailability.preparing,
    dictationSessionOpen: dictation.sessionOpen,
    cancelDictation: dictation.cancel,
  };
}
