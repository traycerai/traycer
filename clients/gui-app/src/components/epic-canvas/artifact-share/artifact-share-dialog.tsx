import { useState, type ReactNode } from "react";
import type {
  GetArtifactShareResponse,
  UpdateArtifactShareResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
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
import {
  useArtifactShareAccess,
  useEpicArtifactShareQuery,
  type ArtifactShareAccess,
} from "@/hooks/epic/use-epic-artifact-share-query";
import {
  useArtifactShareChanging,
  useEpicUpdateArtifactShare,
  type ArtifactShareChange,
  type ArtifactShareTarget,
} from "@/hooks/epic/use-epic-update-artifact-share-mutation";
import {
  ARTIFACT_SHARE_REFUSALS,
  artifactShareReadFailure,
} from "@/lib/artifacts/artifact-share-copy";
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

function ArtifactShareBody(props: ArtifactShareTarget): ReactNode {
  const { answered, current, changing, pending, change, ...read } =
    useOpenedArtifactShare(props);
  return (
    <>
      {current === undefined ? <NoShareYet {...read} /> : null}
      {answered?.audience === "personal" ? (
        // Kept while the sharing is in doubt, for the invites typed into it.
        <div hidden={current === undefined} className="flex flex-col gap-4">
          <PersonalArtifactShareControls
            epicId={props.epicId}
            artifactId={props.artifactId}
            share={answered}
            locked={current === undefined || changing}
            pending={pending}
            onChange={change}
          />
        </div>
      ) : null}
      {current?.audience === "team" ? (
        <div className="flex flex-col items-start gap-3">
          <ShareNote>Only members of this team can open it.</ShareNote>
          <CopyShareLinkButton
            url={current.url}
            label="Copy link"
            disabled={false}
          />
        </div>
      ) : null}
      {current?.audience === "none" ? (
        <ShareNote>{ARTIFACT_SHARE_REFUSALS[current.reason]}</ShareNote>
      ) : null}
    </>
  );
}

interface ArtifactShareRead {
  readonly access: ArtifactShareAccess;
  readonly error: HostRpcError | null;
  readonly reading: boolean;
  readonly onRetry: () => void;
}

interface OpenedArtifactShare extends ArtifactShareRead {
  /** The last answer since the dialog opened. */
  readonly answered: GetArtifactShareResponse | undefined;
  /**
   * `answered`, while nothing puts it in doubt. A failed read does, and so do
   * lost access and a change still on its way from an earlier opening: a link
   * in the answer can be dead by now, or a live one missing from it.
   */
  readonly current: GetArtifactShareResponse | undefined;
  readonly changing: boolean;
  /** The change this dialog waits for. */
  readonly pending: ArtifactShareChange | null;
  /** Answers `null` where the change failed, which the person has been told. */
  readonly change: (
    change: ArtifactShareChange,
  ) => Promise<UpdateArtifactShareResponse | null>;
}

function useOpenedArtifactShare(
  target: ArtifactShareTarget,
): OpenedArtifactShare {
  const { epicId, artifactId } = target;
  const access = useArtifactShareAccess();
  const { data, error, fetchStatus, isFetchedAfterMount, refetch } =
    useEpicArtifactShareQuery({
      epicId,
      artifactId,
      enabled: true,
      staleTime: 0,
    });
  const reading = fetchStatus !== "idle";
  // Access that comes back reads again; the answer is an old one until then.
  const [lapsed, setLapsed] = useState(false);
  if (access !== "open" && !lapsed) setLapsed(true);
  if (access === "open" && lapsed && !reading) setLapsed(false);
  const update = useEpicUpdateArtifactShare({ epicId, artifactId });
  const changing = useArtifactShareChanging({ epicId, artifactId });
  const answered = isFetchedAfterMount ? data : undefined;
  const inDoubt =
    access !== "open" ||
    lapsed ||
    error !== null ||
    (changing && !update.isPending);
  return {
    access,
    // A change reads the sharing again as it ends, whatever the last read did.
    error: changing ? null : error,
    reading,
    onRetry: () => void refetch(),
    answered,
    current: inDoubt ? undefined : answered,
    changing,
    pending: update.isPending ? update.variables : null,
    change: async (next) => {
      try {
        return await update.mutateAsync(next);
      } catch {
        return null;
      }
    },
  };
}

function NoShareYet(props: ArtifactShareRead): ReactNode {
  const { access, error, reading, onRetry } = props;
  if (access === "signed-out")
    return (
      <ShareNote>
        Sign-in couldn&apos;t be confirmed, so sharing can&apos;t be checked.
      </ShareNote>
    );
  if (access === "unsupported")
    return <ShareNote>Sharing isn&apos;t available right now.</ShareNote>;
  if (error === null)
    return (
      <div role="status" aria-label="Loading sharing" className="py-2">
        <AgentSpinningDots
          className={undefined}
          testId="artifact-share-loading"
          variant={undefined}
        />
      </div>
    );
  return (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className="text-ui-sm text-destructive">
        {artifactShareReadFailure(error)}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={reading}
        onClick={onRetry}
      >
        {reading ? (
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
}

function ShareNote(props: { readonly children: ReactNode }) {
  return <p className="text-ui-sm text-muted-foreground">{props.children}</p>;
}
