import { useEffect, useState } from "react";
import {
  hostSettingsRowModel,
  moveProgressText,
  moveStoppedText,
  statusDestination,
} from "@/components/settings/panels/host-overview-settings-card-model";
import {
  giveNotFinishedLine,
  givingComputerLine,
} from "@/components/settings/panels/team-give-copy";
import { unresolvedSetupText } from "@/components/settings/environment/environment-picker-model";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import { moveAttemptUnderWay } from "@/lib/environment/move-in-progress";
import { Group, Row } from "../../controls";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { useFleet } from "../inventory";
import { useOpenMove } from "../move/open";
import { useStoppedMove } from "../move/stopped";
import type { Answer } from "./live";
import {
  HOST_DETAILS_TITLE,
  HostSettingsDetails,
  useHostSubject,
} from "./settings-details";
import type { HostState } from "./state";

interface Shown {
  readonly kind: "local" | "personal" | "team";
  readonly text: string;
  readonly note: string | null;
  readonly move: { readonly label: string; readonly disabled: boolean } | null;
  /** The computer's own answer, whose details can be opened. */
  readonly status: Answer<"environment.status"> | null;
  /** The move that stopped here, to retry or export. */
  readonly stopped: boolean;
}

const SYMBOLS = {
  local: "laptopcomputer",
  personal: "cloud",
  team: "person.2",
} as const;

/** What a computer nobody can reach runs, as the page's environment says it. */
function awayEnvironment(
  host: HostState,
  kind: Shown["kind"],
  label: string,
): Shown {
  const away = { kind, note: null, status: null, stopped: false };
  if (kind === "team")
    return {
      ...away,
      text: label,
      move: { label: "Move to…", disabled: !host.canEdit },
    };
  return {
    ...away,
    text: kind === "local" ? `Local · settings stay on ${host.name}` : label,
    move: { label: "Move when online", disabled: true },
  };
}

/** Where a running move goes, as far as the computer's status names it. */
function movingText(
  status: Answer<"environment.status">,
  counts: { readonly applied: number; readonly total: number },
  name: string,
): string {
  const { applied, total } = counts;
  const destination = statusDestination(status);
  if (destination !== null)
    return moveProgressText(applied, total, destination);
  if (status.moveDestination?.kind !== "local" && total > 0)
    return `Moving settings · ${String(applied)} of ${String(total)} items applied`;
  return localRowCohort(status).kind === "none" ? "Personal" : name;
}

/** The computer answers, but not which environment it runs. */
interface Unconfirmed {
  readonly busy: boolean;
  readonly retry: () => void;
}

function useShown(host: HostState): Shown | Unconfirmed | null {
  const { environments } = useSettings();
  const { remote, live, name } = host;
  const readable =
    remote !== null &&
    host.option?.sandbox === null &&
    host.supports("environment.status") &&
    host.supports("environment.host.read");
  const status = useCell(readable ? (live?.placement ?? null) : null);
  const binding = useCell(readable ? (live?.binding ?? null) : null);
  const model = hostSettingsRowModel(status.data, binding.data, name);
  useFollowed(
    host,
    model.kind === "team"
      ? model.environmentId
      : model.kind === "select"
        ? model.value
        : null,
  );
  const owner = host.item?.owner ?? null;
  const teamLabel = (environmentId: string | null) =>
    environments.list.find((row) => row.id === environmentId)?.label ??
    "a team";

  if (host.phase === "offline") {
    const { selected } = environments;
    if (selected === null) return null;
    return awayEnvironment(
      host,
      host.row?.isStillLocal === true ? "local" : selected.kind,
      selected.label,
    );
  }
  if (!readable) return null;
  if (status.failed || binding.failed)
    return {
      busy: status.loading || binding.loading,
      retry: () => {
        void status.refresh();
        void binding.refresh();
      },
    };
  const data = status.data;
  if (data === null || model.kind === "loading") return null;
  const read = { status: data, stopped: false };
  if (model.kind === "team" || owner?.kind === "team")
    return {
      ...read,
      kind: "team",
      text:
        owner?.kind === "team"
          ? owner.name
          : model.kind === "team"
            ? model.label
            : "Team",
      note: null,
      move: { label: "Move to…", disabled: !host.canEdit },
    };
  if (model.kind === "progress") {
    const { progress } = model;
    const stopped = progress.kind === "move_stopped";
    return {
      status: data,
      stopped,
      kind: "personal",
      text: stopped
        ? moveStoppedText(progress.reason, progress.left)
        : movingText(data, progress, name),
      note: null,
      move: null,
    };
  }
  const target = data.move?.target;
  const givingTo = target?.kind === "team" ? target.environmentId : null;
  const underWay = moveAttemptUnderWay(data);
  const local = model.value === "local";
  return {
    ...read,
    kind: model.value,
    text:
      unresolvedSetupText(data) ??
      (local
        ? `Local · settings stay on ${name}`
        : givingTo !== null && underWay
          ? givingComputerLine(teamLabel(givingTo))
          : "Personal"),
    note:
      givingTo !== null && data.move?.state === "needs_person"
        ? giveNotFinishedLine(teamLabel(givingTo))
        : null,
    move: {
      label: local ? "Move to Personal…" : "Move to…",
      disabled: underWay || !host.canEdit,
    },
  };
}

/**
 * Settings turns to the environment the opened computer turns out to run,
 * unless the person has picked another since. A computer still Local that is
 * shown among Personal's stays there until they open its own settings.
 */
function useFollowed(host: HostState, runs: string | null) {
  const { environments } = useSettings();
  const { picked } = useFleet();
  const [opened] = useState(() => picked.get());
  const { list, selected, select } = environments;
  const preview =
    host.row?.isStillLocal === true && selected?.kind === "personal";
  const next =
    runs === null || preview
      ? undefined
      : list.find(
          (row) =>
            row.id === (runs === "local" ? host.hostId : runs) ||
            (runs === "personal" && row.kind === "personal"),
        );
  const id = next !== undefined && next.id !== selected?.id ? next.id : null;
  useEffect(() => {
    if (id !== null && picked.get() === opened) select(id);
  }, [id, opened, picked, select]);
}

/** Which environment a computer runs, and the way to another one. */
export function EnvironmentGroup({ host }: { host: HostState }) {
  const shown = useShown(host);
  const openMove = useOpenMove();
  const { environments, push, back } = useSettings();
  if (host.option?.sandbox)
    return environments.selected === null ? null : (
      <Group title="Environment">
        <Row
          label={environments.selected.label}
          symbol={SYMBOLS[environments.selected.kind]}
        />
      </Group>
    );
  if (shown === null) return null;
  if ("retry" in shown)
    return (
      <Group title="Environment">
        <Row
          label="Couldn’t confirm the settings for this computer."
          detail="Retry loading settings"
          symbol="arrow.clockwise"
          chevron={false}
          busy={shown.busy}
          onPress={shown.retry}
        />
      </Group>
    );
  const { hostId, name } = host;
  return (
    <Group title="Environment" footer={shown.note}>
      <Row
        label={shown.text}
        symbol={
          shown.stopped ? "exclamationmark.triangle" : SYMBOLS[shown.kind]
        }
      />
      {shown.stopped && shown.status !== null && (
        <StoppedMove host={host} status={shown.status} />
      )}
      {shown.move !== null && (
        <Row
          label={shown.move.label}
          symbol="arrow.right.arrow.left"
          disabled={shown.move.disabled}
          onPress={() => openMove(hostId, name)}
        />
      )}
      {shown.status !== null && (
        <Row
          label="Details"
          symbol="info.circle"
          onPress={() =>
            push({
              title: HOST_DETAILS_TITLE,
              body: (
                <HostSettingsDetails
                  hostId={hostId}
                  name={name}
                  onHost={back}
                />
              ),
            })
          }
        />
      )}
    </Group>
  );
}

function StoppedMove({
  host,
  status,
}: {
  host: HostState;
  status: Answer<"environment.status">;
}) {
  const { hostId, remote, live } = host;
  const { retry, retrying, share, exporting } = useStoppedMove({
    remote,
    subject: useHostSubject(hostId, remote),
    reread: async () => live?.placement.reread(),
  });
  return (
    <>
      {retry !== null && (
        <Row
          label="Retry"
          symbol="arrow.clockwise"
          chevron={false}
          busy={retrying}
          onPress={retry}
        />
      )}
      <Row
        label="Export diagnostics"
        symbol="square.and.arrow.up"
        chevron={false}
        busy={exporting}
        onPress={() => share(status, HOST_DETAILS_TITLE)}
      />
    </>
  );
}
