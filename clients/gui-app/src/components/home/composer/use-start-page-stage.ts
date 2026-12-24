import { useCallback, useEffect, useState, type RefObject } from "react";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { useAskedModelPicker } from "@/hooks/epic/use-asked-model-picker";
import {
  useStartPageOpening,
  type SentStartPage,
} from "@/hooks/sandboxes/use-start-page-opening";
import { takeComposerFocusHandover } from "@/lib/composer/composer-focus-handover";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";

interface StartPageStage {
  readonly opening: SentStartPage | null;
  /** The chat is shown and the composer hidden behind it, where its send runs on. */
  readonly waiting: boolean;
  readonly composerActive: boolean;
  /** `undefined` while the composer's own picker can open. */
  readonly onChooseModel: (() => void) | undefined;
}

/** What the landing composer does while its page draws the chat it sent. */
export function useStartPageStage(input: {
  readonly ownerId: string | null;
  readonly surfaceKey: string;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly activityEnabled: boolean;
}): StartPageStage {
  const { ownerId, surfaceKey, editorRef, activityEnabled } = input;
  const opening = useStartPageOpening(ownerId);
  const waiting = opening !== null && opening.phase.kind !== "ended";

  // The picker is the hidden composer's: the start ends first, and it opens
  // once the composer is shown.
  const [asked, setAsked] = useState<GuiHarnessId>();
  const opened = useCallback((): void => setAsked(undefined), []);
  useAskedModelPicker(surfaceKey, waiting ? undefined : asked, opened);
  const chooseModel = useCallback((): void => {
    useStagedSandboxStore.getState().cancel(surfaceKey);
    setAsked("traycer");
  }, [surfaceKey]);

  // The message came back while the person was typing the next one: the caret
  // goes on after the text, on a phone too.
  useEffect(() => {
    if (waiting || ownerId === null || !takeComposerFocusHandover(ownerId))
      return;
    editorRef.current?.focusAtEnd("reveal-caret");
  }, [editorRef, ownerId, waiting]);

  return {
    opening,
    waiting,
    composerActive: activityEnabled && !waiting,
    onChooseModel: waiting ? chooseModel : undefined,
  };
}
