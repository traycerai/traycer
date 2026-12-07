import { useEffect, type ReactNode } from "react";
import { UpdateProgressBar } from "@/components/host/update-progress-bar";
import { DONE_CLOSE_DELAY_MS } from "@/components/settings/move/done-close-delay";
import {
  GIVE_RESTARTS_ONCE,
  TEAM_CAN_CLAIM,
} from "@/components/settings/panels/team-give-copy";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * A give this window did not start, from the moment its give dialog met it:
 * that it runs, then, once the team owns the computer, that it does, and the
 * dialog closes itself. Drawn from the attempt the section follows; closing it
 * does not stop the give.
 */
export function GiveUnderWayDialog(props: {
  readonly hostName: string;
  readonly teamLabel: string;
  readonly given: boolean;
  /** Stable for the dialog's lifetime: the done view's close is timed on it. */
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-lg"
        showCloseButton={false}
        data-testid="give-under-way-dialog"
      >
        {props.given ? <GivenView {...props} /> : <GivingView {...props} />}
      </DialogContent>
    </Dialog>
  );
}

interface GiveViewProps {
  readonly hostName: string;
  readonly teamLabel: string;
  readonly onClose: () => void;
}

function GivingView(props: GiveViewProps): ReactNode {
  const title = `Giving ${props.hostName} to ${props.teamLabel}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <UpdateProgressBar percent={null} label={title} className={undefined} />
      <DialogDescription>{GIVE_RESTARTS_ONCE}</DialogDescription>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onClose}
        >
          Close
        </Button>
      </DialogFooter>
    </>
  );
}

function GivenView(props: GiveViewProps): ReactNode {
  const { onClose } = props;
  useEffect(() => {
    const timer = setTimeout(onClose, DONE_CLOSE_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [onClose]);
  const title = `${props.hostName} belongs to ${props.teamLabel}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <UpdateProgressBar percent={100} label={title} className={undefined} />
      <p>{TEAM_CAN_CLAIM}</p>
      <DialogDescription>This closes by itself.</DialogDescription>
      <DialogFooter>
        <Button type="button" size="sm" onClick={onClose}>
          Done
        </Button>
      </DialogFooter>
    </>
  );
}
