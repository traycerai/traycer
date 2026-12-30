import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasArtifactEditor } from "../canvas-artifact-editor";
import {
  ARTIFACT_ID,
  storeFromFixture,
  type FixtureCanvasStore,
} from "./canvas-fixtures";

/** Whoever has the canvas that `editor` draws open. */
export const READER = { name: "Ada", color: "#112233" };

export function emptyCanvas(): FixtureCanvasStore {
  return storeFromFixture({
    pages: [{ id: "page-1", name: "Flow" }],
    boards: {},
    notes: {},
    order: [],
  });
}

export function editor(store: FixtureCanvasStore) {
  return (
    <TooltipProvider>
      <CanvasArtifactEditor
        artifactId={ARTIFACT_ID}
        store={store}
        user={READER}
        sourceForBoard={() => null}
        boardFiles={null}
        frameEvents={null}
        liveSlotBudget={0}
        boardByteLengths={null}
      />
    </TooltipProvider>
  );
}
