import { copyShowsWords } from "@/lib/editor/copy-shows-words";
import { copyHoldsChange, readBody } from "./body-change-in-copy";

/**
 * Whether a copy already has a change, each text given as the Yjs updates that
 * make it whole: its paragraphs stand there as the change left them, or its
 * words do in a paragraph that somebody else wrote in as well.
 */
export function copyShowsChange({
  artifactId,
  before,
  after,
  copy,
}: {
  readonly artifactId: string;
  readonly before: readonly Uint8Array[];
  readonly after: readonly Uint8Array[];
  readonly copy: readonly Uint8Array[];
}): boolean {
  const [was, is, has] = [before, after, copy].map((updates) =>
    readBody(artifactId, updates),
  );
  if (was === null || is === null || has === null) return false;
  return copyHoldsChange(was, is, has) || copyShowsWords(was, is, has);
}
