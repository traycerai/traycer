import { useShallow } from "zustand/react/shallow";
import {
  useStagedSandbox,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  useOpeningSendStore,
  type StartPageOpening,
} from "@/stores/sandboxes/opening-send-store";

/** The record without what the box writes to it: a key must not redraw the page. */
export type SentStartPage = Pick<
  StartPageOpening,
  "draftId" | "content" | "settings" | "createdAt" | "phase"
>;

/** The first message the draft's Start page draws as a chat, or `null` for none. */
export function useStartPageOpening(
  draftId: string | null,
): SentStartPage | null {
  return useOpeningSendStore(
    useShallow((state): SentStartPage | null => {
      if (draftId === null || !Object.hasOwn(state.byDraftId, draftId))
        return null;
      const { content, settings, createdAt, phase } = state.byDraftId[draftId];
      return { draftId, content, settings, createdAt, phase };
    }),
  );
}

/**
 * The sandbox staged for the draft, or `null`. Start pages can share a surface:
 * once the draft's message is out, the stage there may be another page's.
 */
export function useStartPageStagedSandbox(
  surfaceKey: string,
  draftId: string,
): StagedSandbox | null {
  const stage = useStagedSandbox(surfaceKey);
  return stage?.ownerId === draftId ? stage : null;
}

/** Whether the draft's create is out, so that its tab cannot move to a new window. */
export function useStartPageSent(draftId: string | null): boolean {
  const kind = useStartPageOpening(draftId)?.phase.kind;
  return kind === "sending" || kind === "unanswered";
}
