import { LandingComposer } from "../landing-composer";
import { useLandingDraftShell } from "@/stores/home/landing-draft-store";

export function ComposerWithDraftShell({
  draftId,
}: {
  readonly draftId: string | null;
}) {
  const shell = useLandingDraftShell(draftId);
  return (
    <LandingComposer
      draftId={draftId}
      pendingCreateId="pending-draft"
      initialSettings={shell.settings}
      workspaceControls={() => null}
    />
  );
}
