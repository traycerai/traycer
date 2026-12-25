import type { SandboxSetupVersion } from "@/components/sandbox-setup/sandbox-setup-account";
import {
  sandboxSetupUsualBuild,
  sandboxSetupUsualWords,
} from "@/components/sandbox-setup/sandbox-setup-image-status";
import {
  sandboxSetupHasPackages,
  sandboxSetupRunningChanges,
  type SandboxSetupRunningChanges,
} from "@/components/sandbox-setup/sandbox-setup-tool-changes";
import { plural } from "@/lib/task-move/task-move-dependencies";
import { listWords } from "@/lib/task-move/task-move-overview";
import { useCell, useHeld } from "../../cell";
import type { SetupStore } from "./store";
import { useToolsCard } from "./tools-card";

/** What saving does to the sandboxes running now, after "Running sandboxes". */
function runningEffect(
  changes: SandboxSetupRunningChanges,
  writtenOn: string | null,
): string {
  switch (changes.kind) {
    case "adds":
      return changes.count === 0
        ? "keep the tools they have."
        : `get ${plural(changes.count, "more tool", "more tools")} when it is ready. Nothing already on them changes.`;
    case "replaces": {
      const from =
        writtenOn === null
          ? ""
          : `, ${writtenOn} from ${listWords(changes.tools.map(({ tool, from: before, to }) => `${tool} ${before} to ${to}`))}`;
      return `switch tools when it is ready${from}. Commands already running keep their versions.`;
    }
    case "unknown":
      return "use this setup's tools when it is ready.";
  }
}

/** The sandbox a proposal was written on got its OS packages while it was. */
function packagesEffect(
  writtenOn: string | null,
  running: number | null,
): string {
  if (writtenOn === null)
    return " They get the OS packages only when they are replaced by new ones.";
  return running === 1
    ? ""
    : " The other running sandboxes get the OS packages only when they are replaced by new ones.";
}

/**
 * What saving a proposal sets off, for the sandboxes to come and for those
 * running now. Null where it cannot be saved, or not by this person.
 */
export function useOnSave(
  store: SetupStore,
  proposed: SandboxSetupVersion,
  inChat: boolean,
): readonly string[] | null {
  const { service, environmentId } = store;
  const { os, sender, sourceHostId, state, versionId } = proposed;
  const settings = useCell(store.settings[os]).data?.value ?? null;
  const refusal = useHeld(store.presses).get(versionId)?.refusal ?? null;
  const offered =
    settings !== null &&
    proposed.current &&
    refusal !== "setup_out_of_date" &&
    (state === "ready" || (state === "sent" && settings.canEdit));
  const viewerId = useCell(service.user).data?.user.id ?? null;
  const builds = useCell(offered ? store.builds : null).data?.value ?? [];
  const listed = useCell(offered ? service.fleet.sandboxes : null).data;
  const inUseId = settings?.running?.versionId ?? null;
  const inUseCard = useToolsCard(store, offered ? inUseId : null);
  if (!offered) return null;

  const { card } = proposed.content;
  const changes = sandboxSetupRunningChanges(card, inUseCard);
  const awake =
    listed?.filter(
      (row) =>
        row.environmentId === environmentId &&
        row.os === os &&
        row.state === "awake",
    ) ?? null;
  const running =
    awake === null
      ? null
      : awake.filter((row) => row.setupBuild !== true).length;
  const received = state === "sent" && sender?.userId !== viewerId;
  const onIt = awake?.some((row) => row.hostId === sourceHostId) === true;
  const writtenOn = !onIt
    ? null
    : received
      ? `${sender?.displayName ?? "the sender"}'s`
      : inChat
        ? "this one"
        : null;
  const usual = sandboxSetupUsualBuild(builds, os);
  const built = usual === null ? "" : `: ${sandboxSetupUsualWords(usual)}`;
  const packages = sandboxSetupHasPackages(card)
    ? packagesEffect(writtenOn, running)
    : "";
  return [
    `New sandboxes start with this setup once its image is built${built}.`,
    ...(running === 0
      ? []
      : [
          `Running sandboxes${running === null ? "" : ` (${running})`} ${runningEffect(changes, writtenOn)}${packages}`,
        ]),
  ];
}
