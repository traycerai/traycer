import { useState, type ReactNode } from "react";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useGitlabUnlinkMutation } from "@/hooks/environment/use-gitlab-link";

/** Ends the person's own link to GitLab in an environment. */
export function GitlabUnlinkDialog(props: {
  readonly environmentId: string;
  readonly name: string;
  /** The "⋯" it was asked from. */
  readonly returnFocusTo: HTMLElement;
  readonly onClose: () => void;
}): ReactNode {
  const { onClose } = props;
  const unlink = useGitlabUnlinkMutation(props.environmentId);
  const [failed, setFailed] = useState(false);
  return (
    <ConfirmDestructiveDialog
      open
      phoneSheet
      onOpenChange={onClose}
      returnFocusTo={props.returnFocusTo}
      title={COPY.unlinkTitle(props.name)}
      description={COPY.unlinkEffect(props.name)}
      cascadeSummary={null}
      actionLabel={COPY.unlinkAction}
      isPending={unlink.isPending}
      blockedReason={null}
      onConfirm={() => {
        setFailed(false);
        unlink.mutate(undefined, {
          onSuccess: onClose,
          onError: () => setFailed(true),
        });
      }}
    >
      {failed ? (
        <p role="alert" className="px-5 pb-5 text-ui-sm text-destructive">
          {COPY.unlinkFailed}
        </p>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}
