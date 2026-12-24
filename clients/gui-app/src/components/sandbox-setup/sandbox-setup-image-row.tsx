import { Fragment, useState, type ReactNode } from "react";
import type { SandboxSetupWorkStage } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { cn } from "@/lib/utils";
import { SandboxSetupCardRow } from "./sandbox-setup-card-row";
import {
  sandboxSetupBuildCredits,
  sandboxSetupBuildTime,
  type SandboxSetupBuildRun,
  type SandboxSetupImageStatus,
  sandboxSetupStageWords,
} from "./sandbox-setup-image-status";
import {
  SandboxSetupBuildClock,
  SandboxSetupImageWords,
  SandboxSetupWorkingDot,
} from "./sandbox-setup-image-words";

/** The saved card's last row: its image, open from the start. */
export function SandboxSetupImageRow(props: {
  readonly image: SandboxSetupImageStatus;
  readonly usual: SandboxSetupBuildRun | null;
  /** What the image means for sandboxes now, or `null` for nothing to say. */
  readonly effect: ReactNode;
  /** `null` with no button to show, so that a row with nothing else stays shut. */
  readonly controls: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const { image, effect, controls } = props;
  const step = reachedStep(image);
  const message = image.kind === "failed" ? image.message : null;
  const empty =
    step === null && message === null && effect === null && controls === null;
  return (
    <SandboxSetupCardRow
      label="Image"
      value={
        <SandboxSetupImageWords kind={image.kind}>
          <RowStatus image={image} usual={props.usual} />
        </SandboxSetupImageWords>
      }
      action={null}
      body={
        empty ? null : (
          <div className="flex flex-col gap-2 text-ui-xs text-muted-foreground @md:pl-15 @max-md:-ml-3">
            {step === null ? null : (
              <ImageSteps reached={step} kind={image.kind} />
            )}
            {message === null ? null : (
              <p className="text-foreground wrap-anywhere">{message}</p>
            )}
            {effect === null ? null : <p>{effect}</p>}
            {controls === null ? null : (
              <div className="flex flex-wrap items-center gap-2">
                {controls}
              </div>
            )}
          </div>
        )
      }
      open={open}
      onOpenChange={setOpen}
      stickyHeader={false}
    />
  );
}

function RowStatus(props: {
  readonly image: SandboxSetupImageStatus;
  readonly usual: SandboxSetupBuildRun | null;
}) {
  const { image } = props;
  switch (image.kind) {
    case "queued":
      return "Queued";
    case "building":
      return (
        <>
          Building
          <SandboxSetupBuildClock
            startedAt={image.startedAt}
            usual={props.usual}
          />
        </>
      );
    case "ready":
      return image.run === null
        ? "Ready"
        : `Ready · built in ${sandboxSetupBuildTime(image.run.durationMs)} · ${sandboxSetupBuildCredits(image.run.costMillicredits)}`;
    case "failed":
      return image.stage === null
        ? "Failed"
        : `Failed while ${sandboxSetupStageWords[image.stage]}`;
    case "replaced":
      return "Not built: a newer build took its place";
    case "cancelled":
      return "Not built";
  }
}

const steps = ["Queued", "Install tools", "Store image", "Ready"];
const stepOfStage: Record<SandboxSetupWorkStage, number> = {
  "installing-tools": 1,
  storing: 2,
};

/** `null` once there is no way left to show, or none is known. */
function reachedStep(image: SandboxSetupImageStatus): number | null {
  switch (image.kind) {
    case "queued":
      return 0;
    case "building":
    case "failed":
      return image.stage === null ? null : stepOfStage[image.stage];
    case "ready":
    case "replaced":
    case "cancelled":
      return null;
  }
}

function ImageSteps(props: {
  readonly reached: number;
  readonly kind: SandboxSetupImageStatus["kind"];
}) {
  const { reached, kind } = props;
  return (
    <ol
      aria-label="Image progress"
      // Tight enough on a phone for the four to share one line.
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 @max-md:gap-x-1"
    >
      {steps.map((step, index) => (
        <Fragment key={step}>
          {index === 0 ? null : (
            <li aria-hidden className="h-px w-3.5 bg-border @max-md:w-1.5" />
          )}
          <li
            aria-current={index === reached ? "step" : undefined}
            className={cn(
              "whitespace-nowrap",
              index <= reached && "text-foreground",
              index === reached && "font-medium",
              index === reached && kind === "failed" && "text-destructive",
            )}
          >
            {index === reached && kind === "building" ? (
              <SandboxSetupWorkingDot />
            ) : (
              <span
                aria-hidden
                className={cn(
                  "me-1.5 inline-block size-2 rounded-full border",
                  stepDot(index, reached, kind),
                )}
              />
            )}
            {step}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

function stepDot(
  index: number,
  reached: number,
  kind: SandboxSetupImageStatus["kind"],
): string {
  if (index < reached) return "border-success bg-success";
  if (index > reached) return "border-muted-foreground/60";
  return kind === "failed"
    ? "border-destructive bg-destructive"
    : "border-primary bg-primary";
}
