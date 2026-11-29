import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";

export function landingComposerSettingsSeedForDraft(
  draftId: string | null,
  draftSettings: ChatRunSettings | null,
  globalLastRunSettings: ChatRunSettings | null,
): ChatRunSettings | null {
  // A draft with no settings was edited before its host resolved, so it was
  // never seeded and has nothing of its own to show.
  if (draftId !== null && draftSettings !== null) return draftSettings;
  return globalLastRunSettings === null
    ? null
    : { ...globalLastRunSettings, ultracode: false };
}
