import { useState, type ReactNode } from "react";
import {
  sandboxSetupVersionBuild,
  type SandboxSetupBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  useSandboxSetupBuilds,
  useSandboxSetupIdentity,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSetupSandboxHere } from "@/hooks/sandbox-setup/use-sandbox-setup-sandboxes";
import { useSetupTime } from "@/hooks/sandbox-setup/use-setup-time";
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
import { useRelativeTimestamp } from "@/lib/relative-time";
import type {
  SandboxSetupRepository,
  SandboxSetupSettings,
  SandboxSetupVersion,
  SandboxSetupVersionStatus,
} from "./sandbox-setup-account";
import { SandboxSetupBuildControls } from "./sandbox-setup-build-controls";
import {
  sandboxSetupLineRepositories,
  sandboxSetupRepositoryWords,
  sandboxSetupSavedVerdict,
} from "./sandbox-setup-card-model";
import { SandboxSetupError } from "./sandbox-setup-cards";
import { SandboxSetupImageRow } from "./sandbox-setup-image-row";
import {
  sandboxSetupImageStatus,
  sandboxSetupUsualBuild,
  type SandboxSetupBuildRun,
  type SandboxSetupImageStatus,
} from "./sandbox-setup-image-status";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";
import { SandboxSetupSavedLine } from "./sandbox-setup-saved-line";
import { sandboxSetupSwitchWords } from "./sandbox-setup-tool-changes";
import {
  SandboxSetupVersionBadge,
  SandboxSetupVersionCard,
  type SandboxSetupVersionPill,
} from "./sandbox-setup-version-card";
import {
  useSandboxSetupToolsHere,
  type SandboxSetupToolsHere,
} from "./use-sandbox-setup-tools-here";

interface SavedSandboxSetupProps {
  readonly environmentId: string;
  readonly version: SandboxSetupVersionStatus;
  /** `null` where the viewer cannot read what the setup holds. */
  readonly evidence: SandboxSetupVersion | null;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly settings: SandboxSetupSettings;
}

/** A saved proposal: one line that follows its image, open to what was saved. */
export function SavedSandboxSetup(
  props: SavedSandboxSetupProps & { readonly readFailed: boolean },
) {
  const builds = useSandboxSetupBuilds(props.environmentId, true);
  return (
    <>
      <SavedSetup {...props} builds={builds.data ?? null} />
      {props.readFailed || builds.isError ? (
        <SandboxSetupError operation="load" />
      ) : null}
    </>
  );
}

/** How a saved setup stands, for what its line and its card may claim. */
interface SavedStanding {
  /** No newer setup is saved. One that is speaks for sandboxes instead. */
  readonly current: boolean;
  /** An image of this setup is what new sandboxes start with. */
  readonly inUse: boolean;
  readonly mine: boolean;
  readonly toolsHere: SandboxSetupToolsHere | null;
  readonly build: SandboxSetupBuild | undefined;
  readonly image: SandboxSetupImageStatus | null;
  readonly usual: SandboxSetupBuildRun | null;
}

function useSavedStanding(
  version: SandboxSetupVersionStatus,
  settings: SandboxSetupSettings,
  known: readonly SandboxSetupBuild[] | null,
): SavedStanding {
  const { versionId, os, approver } = version;
  const builds = known ?? [];
  const { userId } = useSandboxSetupIdentity();
  const current = settings.approved?.versionId === versionId;
  const build = sandboxSetupVersionBuild(builds, version);
  return {
    current,
    inUse: settings.running?.versionId === versionId,
    mine: userId !== null && approver?.userId === userId,
    toolsHere: useSandboxSetupToolsHere({ versionId, settings, builds }),
    build,
    image: imageOf(build, known !== null && current),
    usual: sandboxSetupUsualBuild(builds, os),
  };
}

function SavedSetup(
  props: SavedSandboxSetupProps & {
    readonly builds: readonly SandboxSetupBuild[] | null;
  },
) {
  const { environmentId, version, evidence, settings } = props;
  const standing = useSavedStanding(version, settings, props.builds);
  const { current, image } = standing;
  const onSandbox =
    useSetupSandboxHere({ environmentId, os: version.os }) !== null;
  const waiting = onSandbox && !standing.inUse ? "waiting" : null;
  // Its sender waited for this, so the line says when it came.
  const when = useSetupTime(
    version.sentAt === undefined ? undefined : version.approvedAt,
  );
  const about = current
    ? null
    : sandboxSetupLineRepositories(
        version,
        sandboxSetupRepositoryWords(props.repositories, evidence),
      );
  return (
    <SandboxSetupSavedLine
      verdict={sandboxSetupSavedVerdict(version, standing.mine)}
      image={current ? image : null}
      usual={standing.usual}
      here={standing.toolsHere === null ? waiting : "has-tools"}
      about={when === null ? about : `· ${when}`}
      details={
        evidence === null && image === null ? null : (
          <SavedSetupCard {...props} standing={standing} />
        )
      }
    />
  );
}

/** What was saved, read-only, with how its image is doing. */
function SavedSetupCard(
  props: SavedSandboxSetupProps & { readonly standing: SavedStanding },
) {
  const { environmentId, evidence, standing } = props;
  const { current, image } = standing;
  const canFix = current && standing.build?.failureKind === "script";
  const narrow = useIsNarrowWindow();
  // Held here so a log being read stays open when a rebuild takes its button.
  const [logBuildId, setLogBuildId] = useState<string | null>(null);
  return (
    <>
      <SandboxSetupVersionCard
        environmentId={environmentId}
        repositories={props.repositories}
        version={evidence}
        versionNumber={props.version.versionNumber}
        badge={<SandboxSetupVersionBadge pill={savedPill(image)} />}
        note=""
        message={
          current && image?.kind === "failed"
            ? failureEffect(standing, narrow || props.settings.running === null)
            : null
        }
        past={false}
        lastRow={
          image === null ? null : (
            <SandboxSetupImageRow
              image={image}
              usual={standing.usual}
              effect={current ? imageEffect(image, standing, evidence) : null}
              controls={
                image.kind === "failed" && standing.build !== undefined ? (
                  <SandboxSetupBuildControls
                    environmentId={environmentId}
                    build={standing.build}
                    canFix={canFix}
                    beforeFixOpen={null}
                    onOpenLog={setLogBuildId}
                  />
                ) : null
              }
            />
          )
        }
        footer={null}
      />
      {logBuildId === null ? null : (
        <SandboxSetupLogDialog
          environmentId={environmentId}
          buildId={logBuildId}
          onClose={() => setLogBuildId(null)}
        />
      )}
    </>
  );
}

/** A saved setup with no build yet waits for one, unless a newer one is saved. */
function imageOf(
  build: SandboxSetupBuild | undefined,
  awaited: boolean,
): SandboxSetupImageStatus | null {
  if (build !== undefined) return sandboxSetupImageStatus(build);
  return awaited ? { kind: "queued" } : null;
}

function savedPill(
  image: SandboxSetupImageStatus | null,
): SandboxSetupVersionPill {
  return image?.kind === "failed" || image?.kind === "replaced"
    ? image.kind
    : "saved";
}

/** What an image that did not build leaves sandboxes with. */
function failureEffect(standing: SavedStanding, short: boolean): string {
  if (standing.inUse) return "The last image of this setup is still in use.";
  const saved = `${standing.mine ? "Your" : "The"} setup is saved, but nothing uses it yet.`;
  return short
    ? `${saved} Sandboxes keep what they had.`
    : `${saved} New sandboxes keep starting from the last image that built, and running sandboxes keep the tools they had.`;
}

function imageEffect(
  image: SandboxSetupImageStatus,
  { inUse, toolsHere }: SavedStanding,
  evidence: SandboxSetupVersion | null,
): ReactNode {
  switch (image.kind) {
    case "queued":
    case "building":
      return inUse
        ? "New sandboxes start with the new image once it is ready."
        : "Nothing has changed on any sandbox yet. New sandboxes start with this setup, and running ones switch tools, once the image is ready.";
    case "ready":
      return (
        <>
          New sandboxes start with this setup.
          {toolsHere === null ? null : (
            <SwitchedHere
              switchedAt={toolsHere.switchedAt}
              changes={sandboxSetupSwitchWords(
                toolsHere.changes,
                evidence?.content.card ?? null,
              )}
            />
          )}
        </>
      );
    case "failed":
    case "replaced":
      return null;
  }
}

function SwitchedHere(props: {
  readonly switchedAt: number;
  readonly changes: string;
}) {
  const when = useRelativeTimestamp(props.switchedAt).toLowerCase();
  return props.changes === ""
    ? " This sandbox now has its tools."
    : ` This sandbox switched ${when}: ${props.changes}.`;
}
