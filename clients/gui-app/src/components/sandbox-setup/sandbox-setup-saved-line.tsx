import type { ReactNode } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { OutcomeLine } from "@/components/chat/segments/request-shell";
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
import {
  type SandboxSetupBuildRun,
  type SandboxSetupImageStatus,
  sandboxSetupStageWords,
} from "./sandbox-setup-image-status";
import {
  SandboxSetupBuildClock,
  SandboxSetupImageWords,
} from "./sandbox-setup-image-words";

/**
 * A saved setup, as one line whose end follows its image. A failed image opens
 * it to `details`, where the person learns why.
 */
export function SandboxSetupSavedLine(props: {
  readonly verdict: string;
  /** `null` for a line that follows no image: `about` ends it instead. */
  readonly image: SandboxSetupImageStatus | null;
  readonly usual: SandboxSetupBuildRun | null;
  readonly here: "waiting" | "has-tools" | null;
  /** An image of this setup is what new sandboxes start with. */
  readonly inUse: boolean;
  readonly about: string | null;
  readonly details: ReactNode;
}) {
  const { image } = props;
  const narrow = useIsNarrowWindow();
  const failed = image?.kind === "failed";
  const status =
    image === null || image.kind === "replaced" ? null : (
      <SandboxSetupImageWords kind={image.kind}>
        <LineStatus
          image={image}
          usual={props.usual}
          here={props.here}
          inUse={props.inUse}
        />
      </SandboxSetupImageWords>
    );
  const end =
    status === null || narrow ? (
      props.about
    ) : (
      <span className="block truncate text-end @max-md:text-start @max-md:whitespace-normal">
        {status}
      </span>
    );
  return (
    <OutcomeLine
      icon={failed ? TriangleAlert : Check}
      tone={failed ? "destructive" : "success"}
      verdict={props.verdict}
      verdictKind="name"
      subject={end}
      subjectFit="wrap-narrow"
      mono={false}
      at={null}
      details={props.details}
      // A long chat can hold many saved setups.
      detailsMount="when-opened"
      action={null}
      notice={
        status !== null && narrow ? (
          <p className="text-ui-xs">{status}</p>
        ) : null
      }
      initiallyOpen={failed}
      findUnitId={null}
    />
  );
}

function LineStatus(props: {
  readonly image: Exclude<SandboxSetupImageStatus, { kind: "replaced" }>;
  readonly usual: SandboxSetupBuildRun | null;
  readonly here: "waiting" | "has-tools" | null;
  readonly inUse: boolean;
}) {
  const { image, here } = props;
  switch (image.kind) {
    case "queued":
      return here === "waiting"
        ? "Image: queued · not on this sandbox yet"
        : "Image: queued";
    case "building":
      return (
        <>
          Image:{" "}
          {image.stage === null
            ? "building"
            : sandboxSetupStageWords[image.stage]}
          <SandboxSetupBuildClock
            startedAt={image.startedAt}
            usual={props.usual}
          />
        </>
      );
    case "ready":
      return here === "has-tools"
        ? "Image ready · this sandbox now has the tools"
        : "Image ready";
    case "failed":
      return image.stage === null
        ? "Image did not build"
        : `Image failed while ${sandboxSetupStageWords[image.stage]}`;
    case "cancelled":
      return props.inUse
        ? "Image: not built · the last one is still in use"
        : "Image: not built · nothing uses this setup yet";
  }
}
