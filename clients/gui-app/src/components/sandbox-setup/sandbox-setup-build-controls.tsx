import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SandboxSetupError } from "./sandbox-setup-cards";
import {
  sandboxSetupUsualWords,
  type SandboxSetupBuildRun,
  type SandboxSetupImageStatus,
} from "./sandbox-setup-image-status";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";
import type { SavedSetupActions } from "./use-saved-setup-actions";

interface ImageActionProps {
  /** The saved setup, as a sentence names it: "v4" or "this setup". */
  readonly name: string;
  readonly image: SandboxSetupImageStatus["kind"];
  /** An image of this setup is what new sandboxes start with. */
  readonly inUse: boolean;
  readonly usual: SandboxSetupBuildRun | null;
  readonly narrow: boolean;
}

/** The Image row's buttons: the build's log, and what an editor can do next. */
export function SandboxSetupBuildControls(
  props: ImageActionProps & {
    readonly build: SandboxSetupBuild;
    readonly onOpenLog: (buildId: string) => void;
    /** `null` for a viewer who can only read the log. */
    readonly actions: SavedSetupActions | null;
  },
) {
  const { build, actions } = props;
  // A build that never started has written nothing.
  const hasLog = build.startedAt !== null || props.image === "failed";
  return (
    <>
      {hasLog ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => props.onOpenLog(build.buildId)}
        >
          Open log
        </Button>
      ) : null}
      {actions === null ? null : <ImageAction {...props} actions={actions} />}
    </>
  );
}

function ImageAction(
  props: ImageActionProps & { readonly actions: SavedSetupActions },
) {
  const { image, actions, usual, narrow } = props;
  switch (image) {
    case "queued":
    case "building":
      return (
        <>
          <ActionButton
            label="Cancel build"
            variant="ghost"
            onPress={actions.cancel}
            working={actions.sending === "cancel"}
            disabled={actions.sending !== null}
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
          <ActionButton
            label={label}
            variant="outline"
            onPress={actions.build}
            working={actions.sending === "build"}
            disabled={actions.sending !== null}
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

function ActionButton(props: {
  readonly label: string;
  readonly variant: "outline" | "ghost";
  readonly onPress: () => void;
  readonly working: boolean;
  readonly disabled: boolean;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={props.variant}
      disabled={props.disabled}
      aria-busy={props.working}
      onClick={props.onPress}
    >
      {props.label}
      {props.working ? <SandboxSetupWorking /> : null}
    </Button>
  );
}
