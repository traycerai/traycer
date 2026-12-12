import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { AccountWriteLifetime } from "@/lib/persist/preference-storage";

export interface LandingComposerHandoff {
  readonly sourceDraftId: string;
  readonly lifetime: AccountWriteLifetime;
  readonly destination: {
    readonly userId: string;
    readonly hostId: string;
    readonly epicId: string;
    readonly viewTabId: string;
    readonly chatId: string;
    readonly tileInstanceId: string;
  };
}

interface LandingComposerSourceLease {
  readonly ownsEditor: (
    draftId: string,
    editor: ComposerPromptEditorHandle,
  ) => boolean;
}

const sourceLeases = new Map<string, LandingComposerSourceLease>();

export function registerLandingComposerSource(
  draftId: string,
  lease: LandingComposerSourceLease | null,
): void {
  if (lease === null) sourceLeases.delete(draftId);
  else sourceLeases.set(draftId, lease);
}

export function landingComposerOwnsEditor(
  draftId: string,
  editor: ComposerPromptEditorHandle,
): boolean {
  return sourceLeases.get(draftId)?.ownsEditor(draftId, editor) === true;
}
