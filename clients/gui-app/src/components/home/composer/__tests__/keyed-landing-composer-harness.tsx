import { useState, type ReactElement } from "react";
import { v4 as uuidv4 } from "uuid";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { LandingComposer } from "../landing-composer";

/** Keep the editor mounted when the pre-minted id becomes the active draft id. */
export function KeyedLandingComposerHarness(): ReactElement {
  const draftId = useLandingDraftStore((state) => state.activeDraftId);
  const [pendingCreateId] = useState(() => uuidv4());
  const mountId = draftId ?? pendingCreateId;
  return (
    <LandingComposer
      key={mountId}
      draftId={draftId}
      pendingCreateId={draftId === null ? pendingCreateId : null}
      initialSettings={null}
      workspaceControls={() => null}
    />
  );
}
