import { useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { RemovesKeeps } from "@/components/removes-keeps";
import { useHostPreviousAccountRemove } from "@/hooks/host/use-host-previous-account";
import {
  previousAccountCardLine,
  previousAccountCountsInApp,
} from "@/lib/host/previous-account-copy";
import { cn } from "@/lib/utils";
import {
  PREVIOUS_ACCOUNT_STILL_HERE,
  settingsInAgentsWords,
  signInsCountWords,
  type PreviousAccountHeld,
} from "@traycer-clients/shared/host-client/previous-account-words";

/**
 * A computer that still holds the previous account's settings: the window's
 * card (Sign out, Remove…) and the Remove… question, in the window and in
 * Settings › Host › Overview.
 */

const REMOVE_TITLE = "Remove the previous account's settings?";

/** What Remove… removes and keeps. */
function PreviousAccountRemovesKeeps(props: {
  readonly held: PreviousAccountHeld;
}): ReactNode {
  const counts = previousAccountCountsInApp(props.held);
  return (
    <RemovesKeeps
      removes={[
        settingsInAgentsWords(counts),
        signInsCountWords(counts.signIns),
        "Changes made only on this computer by the previous account",
      ]}
      keeps={["Your projects and their files", "Settings Traycer didn't add"]}
    />
  );
}

/**
 * The window's cover for a held host: the card, and in its place the Remove…
 * question. Drawn inside the window narrator's own surface, so the question
 * replaces the card rather than opening a second dialog under it. `failed`
 * returns to the card, where Remove… can be pressed again.
 */
export function PreviousAccountWindowCover(props: {
  readonly hostId: string;
  readonly held: PreviousAccountHeld;
  /** The existing sign-out; `null` where this surface has no session to end. */
  readonly onSignOut: (() => void) | null;
  readonly renderTitle: (title: string) => ReactNode;
  readonly align: "center" | "end";
}): ReactNode {
  const [asking, setAsking] = useState(false);
  const remove = useHostPreviousAccountRemove(props.hostId);
  const rowClass = cn(
    "flex flex-wrap items-center gap-2",
    props.align === "center" ? "justify-center" : "justify-end",
  );
  if (!asking) {
    return (
      <>
        {props.renderTitle(PREVIOUS_ACCOUNT_STILL_HERE)}
        <p
          className="text-ui-sm text-muted-foreground"
          data-testid="previous-account-card-line"
        >
          {previousAccountCardLine(props.held)}
        </p>
        <div className={rowClass}>
          {props.onSignOut === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={props.onSignOut}
              data-testid="previous-account-sign-out"
            >
              Sign out
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={() => {
              setAsking(true);
            }}
            data-testid="previous-account-remove"
          >
            Remove…
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      {props.renderTitle(REMOVE_TITLE)}
      <PreviousAccountRemovesKeeps held={props.held} />
      <div className={rowClass}>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={remove.isPending}
          onClick={() => {
            setAsking(false);
          }}
          data-testid="previous-account-remove-cancel"
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={remove.isPending}
          onClick={() => {
            remove.mutate(
              {},
              {
                onSuccess: (answer) => {
                  if (answer.outcome === "failed") setAsking(false);
                },
                onError: () => {
                  setAsking(false);
                },
              },
            );
          }}
          data-testid="previous-account-remove-confirm"
        >
          {remove.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Remove
        </Button>
      </div>
    </>
  );
}

/** The Remove… question from Settings › Host › Overview. */
export function PreviousAccountRemoveDialog(props: {
  readonly hostId: string | null;
  readonly held: PreviousAccountHeld;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const remove = useHostPreviousAccountRemove(props.hostId);
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={REMOVE_TITLE}
      description={null}
      cascadeSummary={null}
      actionLabel="Remove"
      isPending={remove.isPending}
      blockedReason={null}
      onConfirm={() => {
        remove.mutate(
          {},
          {
            onSuccess: (answer) => {
              if (answer.outcome !== "failed") props.onOpenChange(false);
            },
          },
        );
      }}
    >
      <div className="px-5 pb-5">
        <PreviousAccountRemovesKeeps held={props.held} />
      </div>
    </ConfirmDestructiveDialog>
  );
}
