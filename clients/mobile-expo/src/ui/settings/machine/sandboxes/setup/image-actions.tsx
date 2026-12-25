import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import type {
  SandboxSetupSettings,
  SandboxSetupVersion,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { sandboxSetupVersionName } from "@/components/sandbox-setup/sandbox-setup-card-model";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import { sandboxSetupUsualWords } from "@/components/sandbox-setup/sandbox-setup-image-status";
import {
  sandboxSetupRunningChanges,
  sandboxSetupRunningWords,
} from "@/components/sandbox-setup/sandbox-setup-tool-changes";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  cancelEffect,
  previousSetupBuild,
} from "../../../../chat/segments/cards/setup-proposal";
import { Row } from "../../../controls";
import { useCell, useHeld } from "../../cell";
import { Refusal } from "../parts";
import type { SavedImage } from "./image";
import type { SetupStore } from "./store";
import { useToolsCard } from "./tools-card";

type Write = "cancel" | "build" | "goBack";

interface ActionsProps {
  readonly store: SetupStore;
  readonly version: SandboxSetupVersion;
  readonly saved: SavedImage;
}

/**
 * What an editor can do about the image of the setup in force: end its build,
 * make it again, or go back to the setup before it. Rows for the caller's card.
 */
export function ImageActions({ store, version, saved }: ActionsProps) {
  const settings = useCell(store.settings[version.os]).data?.value ?? null;
  const approved = settings?.canEdit === true ? settings.approved : null;
  return settings === null ||
    approved?.versionId !== version.versionId ? null : (
    <Actions
      store={store}
      version={version}
      saved={saved}
      settings={settings}
      approved={approved}
    />
  );
}

function Actions({
  store,
  version,
  saved: { build, image, usual },
  settings,
  approved,
}: ActionsProps & {
  readonly settings: SandboxSetupSettings;
  readonly approved: NonNullable<SandboxSetupSettings["approved"]>;
}) {
  const { os, versionId, versionNumber } = version;
  const builds = useCell(store.builds).data?.value ?? [];
  const { cancelling, rebuilding, using } = useHeld(store.images);
  const [failure, setFailure] = useState<{
    readonly write: Write;
    readonly buildId: string | undefined;
  } | null>(null);
  const previous = previousSetupBuild(builds, os, approved);
  const inUseId = settings.running?.versionId ?? null;
  const running = useRunningEffect(store, previous, inUseId);
  const name = sandboxSetupVersionName(versionNumber) ?? "this setup";
  // One write at a time: each changes what the others are about.
  const sending = cancelling !== null || rebuilding !== null || using !== null;

  const about = (write: Write) =>
    (write === "goBack" ? previous : build)?.buildId;
  const send = (write: Write, run: () => Promise<boolean>) => {
    const buildId = about(write);
    setFailure(null);
    void run().then((done) => {
      if (!done) setFailure({ write, buildId });
    });
  };
  const failed = (write: Write) =>
    failure?.write === write && failure.buildId === about(write);

  const building = image.kind === "queued" || image.kind === "building";
  const unbuilt = image.kind === "failed" || image.kind === "cancelled";
  const goBack = (to: SandboxSetupBuild) => {
    if (failed("goBack")) setFailure(null);
    const cost =
      to.imageReusable === true
        ? "Its image already exists, so nothing is built and it costs nothing."
        : usual === null
          ? "Its image is built again."
          : `Its image is built again: ${sandboxSetupUsualWords(usual)}.`;
    Alert.alert("Go back to the previous setup?", `${cost} ${running}`, [
      { text: `Keep ${name}`, style: "cancel" },
      {
        text: "Go back",
        onPress: () =>
          send("goBack", () =>
            store.startFrom(to.buildId, settings.setup.turnOnCount),
          ),
      },
    ]);
  };
  return (
    <>
      {build !== undefined && building && (
        <Row
          label="Cancel build"
          detail={cancelEffect(name, inUseId === versionId, previous !== null)}
          symbol="xmark"
          chevron={false}
          busy={cancelling === os}
          disabled={sending}
          onPress={() => send("cancel", () => store.cancelBuild(os))}
        />
      )}
      {building && failed("cancel") && <Failed write="cancel" />}
      {build !== undefined && unbuilt && (
        <Row
          label={image.kind === "failed" ? "Rebuild" : "Build image"}
          detail={usual === null ? undefined : sandboxSetupUsualWords(usual)}
          symbol="arrow.clockwise"
          chevron={false}
          busy={rebuilding === os}
          disabled={sending}
          onPress={() => send("build", () => store.rebuild(os))}
        />
      )}
      {unbuilt && failed("build") && <Failed write="build" />}
      {previous !== null && (
        <Row
          label="Go back to the previous setup"
          symbol="arrow.uturn.backward"
          chevron={false}
          busy={using === previous.buildId}
          disabled={sending}
          onPress={() => goBack(previous)}
        />
      )}
      {failed("goBack") && <Failed write="goBack" />}
    </>
  );
}

function Failed({ write }: { write: Write }) {
  return (
    <View style={styles.failed}>
      <Refusal>{setupErrorText[write]}</Refusal>
    </View>
  );
}

/** What going back to the setup of `to` does to the sandboxes running now. */
function useRunningEffect(
  store: SetupStore,
  to: SandboxSetupBuild | null,
  inUseId: string | null,
): string {
  const card = useToolsCard(store, to?.versionId ?? null);
  const inUse = useToolsCard(store, to === null ? null : inUseId);
  const keeps = "Running sandboxes keep the tools they have.";
  if (to === null || inUseId === to.versionId) return keeps;
  const changes =
    card === null || card === undefined
      ? ({ kind: "unknown" } as const)
      : sandboxSetupRunningChanges(card, inUse);
  if (sandboxSetupRunningWords(changes) === null) return keeps;
  if (changes.kind === "unknown")
    return "Running sandboxes then use that setup's tools.";
  return `Running sandboxes switch back ${to.imageReusable === true ? "straight away" : "when it is ready"}.`;
}

const styles = StyleSheet.create({
  failed: { paddingHorizontal: 16, paddingBottom: 12 },
});
