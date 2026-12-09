import { useMemo, type ReactNode } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import {
  NEW_TASK_PRESTART_TARGET,
  useNewChatPrestart,
  useNewChatPrestartSlot,
} from "@/lib/epics/new-chat-prestart";
import { useStagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { useLandingLaunchWorkspace } from "./landing-workspace-context";

/**
 * The agent a landing draft's Send would launch, started while the draft is
 * written. A staged sandbox takes the Send elsewhere (`submitDraft`), and a
 * closed draft is not sent from here, so neither holds one.
 */
export function useLandingNewChatPrestart(input: {
  /** The id the draft has, or the one its first edit creates it under. */
  readonly draftKey: string | null;
  readonly hostId: string | null;
  readonly surfaceKey: string;
  readonly hasSubmittableContent: boolean;
  readonly closed: boolean;
  readonly toolbarStore: ComposerToolbarStore;
}): { readonly noteEdit: () => void; readonly connection: ReactNode } {
  const { draftKey, hostId, toolbarStore } = input;
  const prestart = useNewChatPrestartSlot();
  const staged = useStagedSandbox(input.surfaceKey);
  const eligible =
    input.hasSubmittableContent &&
    !input.closed &&
    (staged === null || staged.phase === "handoff");
  const active = prestart.edited && eligible;
  const settings = useStore(
    toolbarStore,
    useShallow((state) => (active ? buildChatRunSettings(state) : null)),
  );
  const workspace = useLandingLaunchWorkspace(draftKey, hostId, active);
  // Only while Send would go ahead: `submitDraft` refuses an empty model.
  const launch = useMemo(
    () =>
      settings === null || settings.model.length === 0 || workspace === null
        ? null
        : { target: NEW_TASK_PRESTART_TARGET, settings, ...workspace },
    [settings, workspace],
  );
  const connection = useNewChatPrestart(prestart, {
    draftKey,
    hostId,
    eligible,
    launch,
  });
  return { noteEdit: prestart.slot.noteEdit, connection };
}
