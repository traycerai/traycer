import { cn } from "@/lib/utils";
import { SandboxSetupFooterButton } from "./sandbox-setup-card-footer";
import { SandboxSetupError } from "./sandbox-setup-cards";
import {
  sandboxSetupUsualWords,
  type SandboxSetupBuildRun,
  type SandboxSetupImageStatus,
} from "./sandbox-setup-image-status";
import type { SavedSetupActions } from "./use-saved-setup-actions";

export interface ImageActionProps {
  /** The saved setup, as a sentence names it: "v4" or "this setup". */
  readonly name: string;
  readonly image: SandboxSetupImageStatus["kind"];
  /** An image of this setup is what new sandboxes start with. */
  readonly inUse: boolean;
  readonly usual: SandboxSetupBuildRun | null;
  readonly narrow: boolean;
  readonly actions: SavedSetupActions;
}

/** The Image row's buttons: the build's log, and what an editor can do next. */
export function SandboxSetupBuildControls(props: {
  /** `null` for a build that has no log. */
  readonly onOpenLog: (() => void) | null;
  /** `null` where the log is all there is to offer. */
  readonly edit: ImageActionProps | null;
}) {
  const { onOpenLog, edit } = props;
  return (
    <>
      {onOpenLog === null ? null : (
        <SandboxSetupFooterButton
          action={{
            label: "Open log",
            onPress: onOpenLog,
            working: false,
            disabled: false,
            offReason: null,
          }}
          variant="outline"
          className={undefined}
        />
      )}
      {edit === null ? null : <ImageAction {...edit} />}
    </>
  );
}

function ImageAction(props: ImageActionProps) {
  const { image, actions, usual, narrow } = props;
  switch (image) {
    case "queued":
    case "building":
      return (
        <>
          <SandboxSetupFooterButton
            action={{
              label: "Cancel build",
              onPress: actions.cancel,
              working: actions.sending === "cancel",
              disabled: actions.sending !== null,
              offReason: null,
            }}
            variant="ghost"
            className={undefined}
          />
          <p className="basis-full">
            {cancelEffect(props.name, props.inUse, actions.goBack !== null)}
          </p>
          {actions.failed === "cancel" ? (
            <SandboxSetupError operation="cancel" />
          ) : null}
        </>
      );
    case "failed":
    case "cancelled": {
      const label = image === "failed" ? "Rebuild" : "Build image";
      return (
        <>
          <SandboxSetupFooterButton
            action={{
              label,
              onPress: actions.build,
              working: actions.sending === "build",
              disabled: actions.sending !== null,
              offReason: null,
            }}
            variant="outline"
            className={undefined}
          />
          {usual === null ? null : (
            <span className={cn(narrow && "basis-full")}>
              {narrow ? `${label}: ` : null}
              {sandboxSetupUsualWords(usual)}
            </span>
          )}
          {actions.failed === "build" ? (
            <SandboxSetupError operation="build" />
          ) : null}
        </>
      );
    }
    case "ready":
    case "replaced":
      return null;
  }
}

function cancelEffect(
  name: string,
  inUse: boolean,
  canGoBack: boolean,
): string {
  const cancel = inUse
    ? `Cancel build keeps the last image of ${name} in use.`
    : `Cancel build keeps ${name} saved but not in use.`;
  return canGoBack
    ? `${cancel} Going back to the previous setup also cancels it.`
    : cancel;
}
