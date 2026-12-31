import type { ComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";

const displayedDraftIds = new WeakMap<
  ComposerEditorIncarnation,
  string | null
>();

export function recordDisplayedComposerDraftId(
  incarnation: ComposerEditorIncarnation | null,
  draftId: string | null,
): void {
  if (incarnation === null) return;
  displayedDraftIds.set(incarnation, draftId);
}

export function readDisplayedComposerDraftId(
  incarnation: ComposerEditorIncarnation | null,
): string | null | undefined {
  if (incarnation === null) return undefined;
  return displayedDraftIds.get(incarnation);
}
