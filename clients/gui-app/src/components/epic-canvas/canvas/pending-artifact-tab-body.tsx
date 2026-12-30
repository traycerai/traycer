import { use, type ReactNode } from "react";
import { DocumentSignInRequired } from "@/components/host/host-sign-in-again";
import { MobileDrawerVisibleTilePaintReporter } from "@/components/layout/shell/mobile-drawer-history-gate";
import { useHostNeedsSignIn } from "@/hooks/host/use-host-credential-status";
import { useTaskCloudDown } from "@/hooks/epic/use-task-cloud-down";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";

/** What an artifact tab shows until the task can say whether its artifact exists. */
export function PendingArtifactTabBody(props: {
  readonly hostId: string | null;
  /** The computer answered that it doesn't hold the artifact, which the cloud may. */
  readonly unconfirmed: boolean;
}): ReactNode {
  const signIn = useHostNeedsSignIn(props.hostId);
  const presentation = use(EpicSessionPresentationContext);
  const cloudIsDown = useTaskCloudDown();
  const failed = presentation?.kind === "failed";
  if (!failed && signIn)
    return (
      <>
        <MobileDrawerVisibleTilePaintReporter ready />
        <DocumentSignInRequired />
      </>
    );
  const needsConnection = !failed && props.unconfirmed && cloudIsDown;
  return (
    <>
      <MobileDrawerVisibleTilePaintReporter ready={failed || needsConnection} />
      <div role="status" className="p-4 text-muted-foreground">
        {pendingCopy(failed, needsConnection)}
      </div>
    </>
  );
}

function pendingCopy(failed: boolean, needsConnection: boolean): string {
  if (failed) return "Artifact unavailable.";
  return needsConnection ? "Connect to open this artifact." : "Loading…";
}
