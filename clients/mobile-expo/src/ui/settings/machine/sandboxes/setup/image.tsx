import type { SandboxSetupVersion } from "@/components/sandbox-setup/sandbox-setup-account";
import {
  sandboxSetupBuildCredits,
  sandboxSetupBuildTime,
  sandboxSetupImageStatus,
  sandboxSetupStageWords,
  sandboxSetupUsualBuild,
  type SandboxSetupBuildRun,
  type SandboxSetupImageStatus,
} from "@/components/sandbox-setup/sandbox-setup-image-status";
import {
  sandboxSetupRunningChanges,
  sandboxSetupRunningWords,
} from "@/components/sandbox-setup/sandbox-setup-tool-changes";
import {
  sandboxSetupVersionBuild,
  type SandboxSetupBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useNavigator } from "../../../../shell/navigator";
import { Group, Row } from "../../../controls";
import { useCell } from "../../cell";
import { useMinute } from "../model";
import { ImageActions } from "./image-actions";
import { openLog } from "./log";
import { Blank, Standing, type Tone } from "./parts";
import type { SetupStore } from "./store";
import { useToolsCard } from "./tools-card";

export interface SavedImage {
  readonly image: SandboxSetupImageStatus;
  readonly usual: SandboxSetupBuildRun | null;
  /** What it leaves sandboxes with; null for nothing to say. */
  readonly effect: string | null;
  /** The build whose log can be read; one that never started has none. */
  readonly logBuildId: string | null;
  /** Undefined while a saved setup waits for its first build. */
  readonly build: SandboxSetupBuild | undefined;
}

/** A saved version's image, or null for a version that has none to show. */
export function useVersionImage(
  store: SetupStore,
  version: SandboxSetupVersion,
): SavedImage | null {
  const { os, versionId } = version;
  const saved = version.state === "approved";
  const settings = useCell(store.settings[os]).data?.value ?? null;
  const listed = useCell(saved ? store.builds : null).data?.value ?? null;
  const inUseId = settings?.running?.versionId ?? null;
  const inUseCard = useToolsCard(store, saved ? inUseId : null);
  if (!saved) return null;
  const builds = listed ?? [];
  const build = sandboxSetupVersionBuild(builds, version);
  // No newer setup is saved. One that is speaks for sandboxes instead.
  const current = settings?.approved?.versionId === versionId;
  const image = ((): SandboxSetupImageStatus | null => {
    if (build !== undefined) return sandboxSetupImageStatus(build);
    // A saved setup with no build yet waits for one.
    return listed !== null && current ? { kind: "queued" } : null;
  })();
  if (image === null) return null;
  const inUse = inUseId === versionId;
  const running = sandboxSetupRunningWords(
    sandboxSetupRunningChanges(version.content.card, inUseCard),
  );
  return {
    image,
    usual: sandboxSetupUsualBuild(builds, os),
    effect: current ? effectOf(image.kind, inUse, running) : null,
    logBuildId:
      build !== undefined &&
      (build.startedAt !== null || image.kind === "failed")
        ? build.buildId
        : null,
    build,
  };
}

function effectOf(
  kind: SandboxSetupImageStatus["kind"],
  inUse: boolean,
  running: string | null,
): string | null {
  switch (kind) {
    case "queued":
    case "building":
      return inUse
        ? "New sandboxes start with the new image once it is ready."
        : `Nothing has changed on any sandbox yet. New sandboxes start with this setup${
            running === null
              ? " once the image is ready. Running ones keep the tools they have."
              : `, and running ones ${running}, once the image is ready.`
          }`;
    case "ready":
      return "New sandboxes start with this setup.";
    case "cancelled":
      return `The build was cancelled. ${
        inUse
          ? "The last image of this setup is still in use."
          : "Sandboxes stay as they are until an image is built."
      }`;
    case "failed":
      return inUse
        ? "The last image of this setup is still in use."
        : "The setup is saved, but nothing uses it yet. Sandboxes keep what they had.";
    case "replaced":
      return null;
  }
}

/** How the image is doing, in one line. */
export function ImageLine({ saved: { image, usual } }: { saved: SavedImage }) {
  const now = useMinute();
  const [tone, state, about] = ((): readonly [Tone, string, string | null] => {
    switch (image.kind) {
      case "queued":
        return ["quiet", "Queued", null];
      case "building": {
        const spent =
          image.startedAt === null
            ? null
            : sandboxSetupBuildTime(now - image.startedAt);
        return [
          "quiet",
          image.stage === null
            ? "Building"
            : `Building: ${sandboxSetupStageWords[image.stage]}`,
          spent === null || usual === null
            ? spent
            : `${spent} of about ${sandboxSetupBuildTime(usual.durationMs)}`,
        ];
      }
      case "ready":
        return [
          "success",
          "Ready",
          image.run === null
            ? null
            : `built in ${sandboxSetupBuildTime(image.run.durationMs)} · ${sandboxSetupBuildCredits(image.run.costMillicredits)}`,
        ];
      case "failed":
        return [
          "destructive",
          image.stage === null
            ? "Failed"
            : `Failed while ${sandboxSetupStageWords[image.stage]}`,
          image.message,
        ];
      case "replaced":
        return ["quiet", "Not built: a newer build took its place", null];
      case "cancelled":
        return ["quiet", "Not built", null];
    }
  })();
  return <Standing tone={tone} state={state} about={about} />;
}

/** A saved version's image, what it means for sandboxes, and what can be done. */
export function VersionImage({
  store,
  version,
}: {
  store: SetupStore;
  version: SandboxSetupVersion;
}) {
  const navigator = useNavigator();
  const saved = useVersionImage(store, version);
  if (saved === null) return null;
  const { effect, logBuildId } = saved;
  return (
    <Group title="Image">
      <Row label="Image" detail={<ImageLine saved={saved} />} />
      {effect !== null && <Blank>{effect}</Blank>}
      {logBuildId !== null && (
        <Row
          label="Open log"
          symbol="doc.text"
          onPress={() => openLog(navigator, store, logBuildId)}
        />
      )}
      <ImageActions store={store} version={version} saved={saved} />
    </Group>
  );
}
