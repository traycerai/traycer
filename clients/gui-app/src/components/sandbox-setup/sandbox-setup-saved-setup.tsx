import { useState, type ComponentProps, type ReactNode } from "react";
import {
  sandboxSetupVersionBuild,
  type SandboxSetupBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  useSandboxSetupBuilds,
  useSandboxSetupIdentity,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { AskSandboxSetupBot } from "@/hooks/sandbox-setup/use-ask-bot-to-fix-setup";
import { useSetupSandboxHere } from "@/hooks/sandbox-setup/use-sandbox-setup-sandboxes";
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
  sandboxSetupVersionName,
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
import { SandboxSetupSavedFooter } from "./sandbox-setup-saved-footer";
import { SandboxSetupSavedLine } from "./sandbox-setup-saved-line";
import {
  sandboxSetupRunningWords,
  sandboxSetupSwitchWords,
} from "./sandbox-setup-tool-changes";
import {
  SandboxSetupVersionBadge,
  SandboxSetupVersionCard,
  type SandboxSetupVersionPill,
} from "./sandbox-setup-version-card";
import {
  useSandboxSetupRunningChanges,
  type SandboxSetupRunningChangesInput,
} from "./use-sandbox-setup-save-facts";
import {
  useSandboxSetupToolsHere,
  type SandboxSetupToolsHere,
} from "./use-sandbox-setup-tools-here";
import {
  useSavedSetupActions,
  type SavedSetupActions,
} from "./use-saved-setup-actions";

interface SavedSandboxSetupProps {
  readonly environmentId: string;
  readonly version: SandboxSetupVersionStatus;
  /** `null` where the viewer cannot read what the setup holds. */
  readonly evidence: SandboxSetupVersion | null;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly settings: SandboxSetupSettings;
  /** The way to ask the bot that wrote it, where there is one. */
  readonly ask: AskSandboxSetupBot | undefined;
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
    toolsHere: useSandboxSetupToolsHere(versionId),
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
  const actions = useSavedSetupActions({
    environmentId,
    os: version.os,
    settings,
    builds: props.builds ?? [],
    build: standing.build,
  });
  const waiting = onSandbox && !standing.inUse ? "waiting" : null;
  return (
    <SandboxSetupSavedLine
      verdict={sandboxSetupSavedVerdict(version, standing.mine)}
      image={current ? image : null}
      usual={standing.usual}
      here={standing.toolsHere === null ? waiting : "has-tools"}
      inUse={standing.inUse}
      about={
        current
          ? null
          : sandboxSetupLineRepositories(
              version,
              sandboxSetupRepositoryWords(props.repositories, evidence),
            )
      }
      details={
        evidence === null && image === null ? null : (
          <SavedSetupCard
            {...props}
            standing={standing}
            actions={current ? actions : null}
          />
        )
      }
    />
  );
}

/** What was saved, read-only, with how its image is doing. */
function SavedSetupCard(
  props: SavedSandboxSetupProps & {
    readonly standing: SavedStanding;
    /** `null` for a viewer who cannot edit setup, or with a newer one saved. */
    readonly actions: SavedSetupActions | null;
  },
) {
  const { environmentId, evidence, standing, actions, ask } = props;
  const { current, image, build, inUse, usual } = standing;
  const { versionNumber } = props.version;
  const name = sandboxSetupVersionName(versionNumber) ?? "this setup";
  const narrow = useIsNarrowWindow();
  // Held here so a log being read stays open when a rebuild takes its button.
  const [logBuildId, setLogBuildId] = useState<string | null>(null);
  return (
    <>
      <SandboxSetupVersionCard
        environmentId={environmentId}
        repositories={props.repositories}
        version={evidence}
        versionNumber={versionNumber}
        badge={<SandboxSetupVersionBadge pill={savedPill(image, inUse)} />}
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
              usual={usual}
              effect={current ? imageEffect(image, standing, props) : null}
              controls={imageControls({
                build,
                name,
                image: image.kind,
                actions,
                inUse,
                usual,
                narrow,
                openLog: setLogBuildId,
              })}
            />
          )
        }
        footer={
          actions === null ? null : (
            <SandboxSetupSavedFooter
              environmentId={environmentId}
              actions={actions}
              name={name}
              inUseId={props.settings.running?.versionId ?? null}
              usual={usual}
              build={build}
              ask={ask ?? null}
            />
          )
        }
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
  inUse: boolean,
): SandboxSetupVersionPill {
  if (image?.kind === "cancelled" && !inUse) return "unused";
  return image?.kind === "failed" || image?.kind === "replaced"
    ? image.kind
    : "saved";
}

/** `null` with neither a log to open nor anything to do about the image. */
function imageControls({
  build,
  openLog,
  ...props
}: Omit<ComponentProps<typeof SandboxSetupBuildControls>, "onOpenLog"> & {
  readonly build: SandboxSetupBuild | undefined;
  readonly openLog: (buildId: string) => void;
}): ReactNode {
  if (build === undefined) return null;
  const { image, actions } = props;
  // A build that never started has written nothing.
  const hasLog = build.startedAt !== null || image === "failed";
  const settled = image === "ready" || image === "replaced";
  if (!hasLog && (actions === null || settled)) return null;
  return (
    <SandboxSetupBuildControls
      {...props}
      onOpenLog={hasLog ? () => openLog(build.buildId) : null}
    />
  );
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
  { environmentId, evidence, settings }: SavedSandboxSetupProps,
): ReactNode {
  switch (image.kind) {
    case "queued":
    case "building":
      return inUse ? (
        "New sandboxes start with the new image once it is ready."
      ) : (
        <NothingChangedYet
          environmentId={environmentId}
          setup={evidence}
          inUseId={settings.running?.versionId ?? null}
        />
      );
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
    case "cancelled":
      return `The build was cancelled. ${
        inUse
          ? "The last image of this setup is still in use."
          : "Sandboxes stay as they are until an image is built."
      }`;
    case "failed":
    case "replaced":
      return null;
  }
}

function NothingChangedYet(props: SandboxSetupRunningChangesInput) {
  const running = sandboxSetupRunningWords(
    useSandboxSetupRunningChanges(props),
  );
  return `Nothing has changed on any sandbox yet. New sandboxes start with this setup${
    running === null
      ? " once the image is ready. Running ones keep the tools they have."
      : `, and running ones ${running}, once the image is ready.`
  }`;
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
