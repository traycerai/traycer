import { use, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import {
  ownsAnchoredDraft,
  useAnchoredDraftStore,
  type AnchoredDraftOwner,
} from "@/stores/comments/anchored-draft-store";
import { CanvasCommentedSpotContext } from "./canvas-commented-spot-context";

export function CanvasCommentedSpotProvider(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly owner: AnchoredDraftOwner;
  readonly children: ReactNode;
}) {
  const { epicId, artifactId, owner } = props;
  const docked = use(TileDockContext) !== null;
  const spot = useAnchoredDraftStore(
    useShallow((state) => {
      const draft = state.byEpicId[epicId];
      return docked &&
        ownsAnchoredDraft(draft, owner) &&
        draft.artifactId === artifactId
        ? { anchor: draft.anchor, selection: draft.selection }
        : null;
    }),
  );
  return (
    <CanvasCommentedSpotContext value={spot}>
      {props.children}
    </CanvasCommentedSpotContext>
  );
}
