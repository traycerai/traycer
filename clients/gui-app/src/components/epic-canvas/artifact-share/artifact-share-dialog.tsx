import type { ReactNode } from "react";
import { epicShareRefusalFromErrorCode } from "@traycer/protocol/host/epic/share-refusal";
import type { GetArtifactShareResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useEpicArtifactShareQuery } from "@/hooks/epic/use-epic-artifact-share-query";
import { shareRefusalMessage } from "@/lib/host-error-toast";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { PersonalArtifactShareControls } from "./personal-artifact-share-controls";
import { CopyShareLinkButton } from "./copy-share-link-button";

interface ArtifactShareDialogProps {
  readonly epicId: string;
  readonly artifactId: string;
  /** The artifact's name, or `null` where its own tile is already showing it. */
  readonly title: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly returnFocusTo: HTMLElement | null;
}

/** Shares one artifact outside its task, on every surface that offers it. */
export function ArtifactShareDialog(props: ArtifactShareDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        returnFocusTo={props.returnFocusTo}
        className="flex w-[min(92vw,28rem)] flex-col overflow-hidden sm:max-w-md"
        data-testid="artifact-share-dialog"
        {...(props.title === null ? { "aria-describedby": undefined } : {})}
      >
        <DialogHeader>
          <DialogTitle>Share artifact</DialogTitle>
          {props.title === null ? null : (
            <DialogDescription className="wrap-anywhere">
              {props.title}
            </DialogDescription>
          )}
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5">
          <ArtifactShareBody
            epicId={props.epicId}
            artifactId={props.artifactId}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ArtifactShareBody(props: {
  readonly epicId: string;
  readonly artifactId: string;
}): ReactNode {
  const { epicId, artifactId } = props;
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  // An answer already held shows at once and is always asked again.
  const { data, error, isFetching, refetch } = useEpicArtifactShareQuery({
    epicId,
    artifactId,
    enabled: true,
    staleTime: 0,
  });
  if (!cloudAuthorized)
    return (
      <ShareNote>
        Sign-in couldn&apos;t be confirmed, so sharing can&apos;t be checked.
      </ShareNote>
    );
  if (data !== undefined && lastingHostRefusal(error) === null)
    return <SharedWith epicId={epicId} artifactId={artifactId} share={data} />;
  if (error !== null)
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-ui-sm text-destructive">
          {shareReadFailure(error)}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          {isFetching ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Try again
        </Button>
      </div>
    );
  return (
    <div role="status" aria-label="Loading sharing" className="py-2">
      <AgentSpinningDots
        className={undefined}
        testId="artifact-share-loading"
        variant={undefined}
      />
    </div>
  );
}

function SharedWith(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly share: GetArtifactShareResponse;
}): ReactNode {
  const { share } = props;
  switch (share.audience) {
    case "personal":
      return (
        <PersonalArtifactShareControls
          epicId={props.epicId}
          artifactId={props.artifactId}
          share={share}
        />
      );
    case "team":
      return (
        <div className="flex flex-col items-start gap-3">
          <ShareNote>Only members of this team can open it.</ShareNote>
          <CopyShareLinkButton url={share.url} />
        </div>
      );
    case "none":
      return <ShareNote>{NOTHING_TO_SHARE[share.reason]}</ShareNote>;
  }
}

/** Reached when sharing ends while the dialog is open. */
const NOTHING_TO_SHARE: Record<
  Extract<GetArtifactShareResponse, { audience: "none" }>["reason"],
  string
> = {
  "not-owner": "Only this task's owner can share its artifacts.",
  "artifact-missing": "This artifact was deleted.",
  "kind-unsupported": "This kind of artifact can't be shared.",
};

function shareReadFailure(error: HostRpcError): string {
  const refusal = epicShareRefusalFromErrorCode(error.code);
  if (refusal !== null) return shareRefusalMessage(refusal);
  return lastingHostRefusal(error) === "access-refused"
    ? "You can't share this artifact."
    : "Couldn't load how this artifact is shared.";
}

function ShareNote(props: { readonly children: ReactNode }) {
  return <p className="text-ui-sm text-muted-foreground">{props.children}</p>;
}
