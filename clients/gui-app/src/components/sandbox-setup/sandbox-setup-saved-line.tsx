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
  /** `null` where the server does not say who saved it. */
  readonly savedBy: string | null;
  /** `null` for a line that follows no image: `about` ends it instead. */
  readonly image: SandboxSetupImageStatus | null;
  readonly usual: SandboxSetupBuildRun | null;
  readonly here: "waiting" | "has-tools" | null;
  readonly about: string | null;
  readonly details: ReactNode;
}) {
  const { image, savedBy } = props;
  const narrow = useIsNarrowWindow();
  const failed = image?.kind === "failed";
  const status =
    image === null || image.kind === "replaced" ? null : (
      <SandboxSetupImageWords kind={image.kind}>
        <LineStatus image={image} usual={props.usual} here={props.here} />
      </SandboxSetupImageWords>
    );
  const end =
    status === null || narrow ? (
      props.about
    ) : (
      <span className="block truncate text-end">{status}</span>
    );
  return (
    <OutcomeLine
      // The line reads `initiallyOpen` once, so a failure starts it afresh.
      key={failed ? "failed" : "saved"}
      icon={failed ? TriangleAlert : Check}
      tone={failed ? "destructive" : "success"}
      verdict={savedBy === null ? "Setup saved" : `Setup saved by ${savedBy}`}
      verdictKind="name"
      subject={end}
      mono={false}
      at={null}
      details={props.details}
      // A long chat can hold many saved setups.
      detailsMount="when-opened"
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
  }
}
