import { LocalHostStartDialog } from "@/components/host/local-host-start-dialog";
import { useRef } from "react";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";

import { HostRestartSessions } from "@/components/host/host-restart-sessions";

interface RestartHostConfirmDialogProps {
  readonly local?: {
    readonly lastVersion: string | null;
    readonly ownerId?: string;
    readonly canStart?: () => boolean;
  };
  readonly hostId: string | null;
  readonly open: boolean;
  readonly isPending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}

export function RestartHostConfirmDialog(props: RestartHostConfirmDialogProps) {
  const navigationCloseRef = useRef(false);
  const confirm = (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={props.open}
      onOpenChange={props.onOpenChange}
      onCloseAutoFocus={(event) => {
        if (!navigationCloseRef.current) return;
        navigationCloseRef.current = false;
        event.preventDefault();
      }}
      title="Restart host?"
      description="Restarting will stop in-progress agents, end any running terminal sessions, and cancel in-flight requests against this host."
      cascadeSummary={null}
      actionLabel="Restart host"
      isPending={props.isPending}
      onConfirm={props.onConfirm}
    >
      {props.open && props.hostId !== null ? (
        <HostRestartSessions
          hostId={props.hostId}
          disabled={props.isPending}
          onNavigate={() => {
            navigationCloseRef.current = true;
            props.onOpenChange(false);
          }}
        />
      ) : null}
    </ConfirmDestructiveDialog>
  );
  if (!props.open || !props.local) return confirm;
  return (
    <LocalHostStartDialog
      hostId={props.hostId}
      {...props.local}
      onClose={() => props.onOpenChange(false)}
    >
      {confirm}
    </LocalHostStartDialog>
  );
}
