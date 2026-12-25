import { useState } from "react";
import { describeOverviewDegrade } from "@/components/settings/panels/host-overview-model";
import { formatInstallDate } from "@/components/settings/panels/host-settings-panel-model";
import { inFlightUpdateKind } from "@/components/settings/panels/host-overview-status-model";
import { HOST_UPDATE_PENDING_LABEL } from "@/lib/host/version-skew-copy";
import type { HostVersionRow } from "@/components/settings/panels/host-version-rows";
import type { SFSymbol } from "expo-symbols";
import {
  confirmDestructive,
  Group,
  MainButton,
  Note,
  Page,
  Row,
  Toggle,
} from "../../controls";
import { copyValue } from "./facts";
import type { HostOverviewAnswerKind } from "../reference/host-updates";
import { useHostControl, type HostControl } from "./control";
import { UpdateRow, useFinish } from "./notices";
import { useHost, type HostState } from "./state";
import { usePolicyWrite } from "./work";

const ANSWERS: Record<
  HostOverviewAnswerKind,
  { readonly symbol: SFSymbol; readonly title: string } | null
> = {
  available: { symbol: "arrow.up.circle", title: "Update available" },
  "needs-cli": { symbol: "terminal", title: "Needs newer CLI tools" },
  "restart-to-finish": {
    symbol: "arrow.clockwise",
    title: "Restart to finish",
  },
  stranded: {
    symbol: "arrow.triangle.branch",
    title: "Release candidate on another release line",
  },
  "not-installable": {
    symbol: "nosign",
    title: "Update unavailable for this host",
  },
  unreachable: {
    symbol: "exclamationmark.circle",
    title: "Update check failed",
  },
  "check-failed": {
    symbol: "exclamationmark.circle",
    title: "Update check failed",
  },
  latest: null,
  checking: null,
};

/** The one button that brings a computer to its newest version. */
export function UpdateButton({
  host,
  control,
}: {
  host: HostState;
  control: HostControl;
}) {
  const { updates, facts, pending } = control;
  const auto =
    host.row?.versionFacts?.autoUpdate ?? host.item?.updatePolicy !== "manual";
  const { updatable } = updates;
  if (
    host.phase !== "usable" ||
    updates.degrade !== null ||
    updates.remedy !== null ||
    updatable === null ||
    ANSWERS[updates.answer.kind] === null ||
    inFlightUpdateKind(facts.view) !== null ||
    host.row?.versionFacts?.updateAsked === true
  )
    return null;
  return (
    <MainButton
      label={auto ? "Update now" : `Update to ${updatable}`}
      busy={updates.sending !== null}
      disabled={pending || updates.checking}
      onPress={() => updates.install(updatable, false)}
    />
  );
}

/** What the last check says, and what stands in the way of the update. */
function Answer({
  host,
  control,
  onDoctor,
}: {
  host: HostState;
  control: HostControl;
  onDoctor: () => void;
}) {
  const { updates, facts } = control;
  const { degrade, answer, remedy } = updates;
  if (degrade !== null)
    return (
      <Group>
        <Row
          label="Updates aren't managed here"
          detail={describeOverviewDegrade(degrade, host.name)}
          symbol="lock"
        />
      </Group>
    );
  const look = ANSWERS[answer.kind];
  const inFlight = inFlightUpdateKind(facts.view) !== null;
  if (look === null || (inFlight && remedy === null))
    return updates.attemptFailure === null ? null : (
      <Group>
        <Row label={updates.attemptFailure} symbol="exclamationmark.circle" />
      </Group>
    );
  return (
    <Group footer={updates.failure}>
      <Row label={look.title} detail={answer.text} symbol={look.symbol} />
      {remedy?.actions.map((action) =>
        action.kind === "copy-command" ? (
          <Row
            key={action.kind}
            label={action.label}
            symbol="doc.on.doc"
            chevron={false}
            onPress={() => copyValue(action.command, "Command copied")}
          />
        ) : action.kind === "help" ? (
          <Row key={action.kind} label={action.label} onPress={onDoctor} />
        ) : null,
      )}
    </Group>
  );
}

function AutoUpdate({
  host,
  control,
}: {
  host: HostState;
  control: HostControl;
}) {
  const write = usePolicyWrite(host);
  if (host.item === null) return null;
  const facts = host.row?.versionFacts ?? null;
  const asked =
    facts === null
      ? host.item.status.updateState === "pending"
      : facts.updateAsked;
  const { policy } = control.work;
  const auto =
    policy?.updatePolicy !== undefined
      ? policy.updatePolicy === "auto"
      : (facts?.autoUpdate ?? host.item.updatePolicy === "auto");
  const installed = facts?.currentVersion ?? host.item.status.appVersion;
  return (
    <Group footer="Applied on this host’s next check-in — within ~10 minutes, and only when no sessions are running.">
      <Toggle
        label={facts === null ? "Auto-update" : "Update automatically"}
        value={auto}
        disabled={policy !== null || !control.mayWritePolicy}
        onChange={(next) =>
          void write({
            updatePolicy: next ? "auto" : "manual",
            desiredVersion: undefined,
            force: undefined,
          })
        }
      />
      {installed !== null && (
        <Row
          label={`Traycer ${installed}`}
          detail={
            facts?.line ?? (asked ? HOST_UPDATE_PENDING_LABEL : undefined)
          }
        />
      )}
    </Group>
  );
}

function versionTags(row: HostVersionRow): string {
  return [
    row.isLatest ? "Latest" : null,
    row.isInstalled ? "Installed" : null,
    row.yanked ? "Yanked" : null,
    row.newerData ? "Newer data" : null,
    formatInstallDate(row.releasedAt),
  ]
    .filter((tag) => tag !== null)
    .join(" · ");
}

function Versions({
  control,
  showAll,
  onShowAll,
}: {
  control: HostControl;
  showAll: boolean;
  onShowAll: (next: boolean) => void;
}) {
  const { updates, facts, pending, mayWritePolicy } = control;
  const { rows, checking } = updates;
  const inFlight = inFlightUpdateKind(facts.view) !== null;
  const blocked = pending || !mayWritePolicy || checking;
  const install = (row: HostVersionRow) => {
    const { version, storeFormatConfirmation } = row;
    if (storeFormatConfirmation === null) {
      updates.install(version, false);
      return;
    }
    confirmDestructive({
      title: `Install v${version} over newer data?`,
      message: storeFormatConfirmation,
      action: "Install anyway",
      onConfirm: () => updates.install(version, true),
    });
  };
  return (
    <>
      <Group
        title="Install a different version"
        footer={
          updates.newerDataNotice
            ? "Older versions that can’t open this device’s agents or local tasks can still be installed with Install anyway, at the cost of access to them until the host is updated again."
            : undefined
        }
      >
        <Row label="Install a specific host version — upgrade to a release candidate or hotfix, or downgrade to an earlier release." />
        <Toggle
          label="Include release candidates"
          detail={[
            "Show RC host versions when choosing a version.",
            updates.preReleasesWhy,
          ]
            .filter((line) => line !== null)
            .join(" ")}
          value={updates.preReleases}
          disabled={checking || pending}
          onChange={updates.setPreReleases}
        />
        {!inFlight && (
          <Row
            label="Check now"
            symbol="arrow.clockwise"
            chevron={false}
            busy={checking}
            disabled={pending}
            onPress={updates.check}
          />
        )}
      </Group>
      {updates.awaiting || rows.length === 0 ? (
        <Note>
          {checking
            ? "Asking this host which versions it can install…"
            : "This host didn’t return a list of installable versions."}
        </Note>
      ) : (
        <Group footer={updates.failure}>
          {rows.map((row) => {
            const sending = updates.sending?.version === row.version;
            const anyway = row.storeFormatConfirmation !== null;
            const refused =
              row.isInstalled ||
              row.yanked ||
              (row.unavailableReason !== null && !anyway);
            return (
              <Row
                key={row.version}
                label={`v${row.version}`}
                detail={[
                  versionTags(row),
                  row.unavailableDetail ?? row.unavailableReason,
                ]
                  .filter((line) => line !== null)
                  .join("\n")}
                value={
                  refused ? undefined : anyway ? "Install anyway" : "Install"
                }
                chevron={false}
                busy={sending}
                disabled={!row.isInstalled && (refused || blocked) && !sending}
                onPress={refused ? undefined : () => install(row)}
              />
            );
          })}
          {updates.total > rows.length || showAll ? (
            <Row
              label={showAll ? "Show recent" : "Show all"}
              chevron={false}
              onPress={() => onShowAll(!showAll)}
            />
          ) : null}
        </Group>
      )}
    </>
  );
}

export function UpdatesPage({
  hostId,
  name,
  incarnation,
  onDoctor,
}: {
  hostId: string;
  name: string;
  incarnation: string;
  onDoctor: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const host = useHost(hostId, name);
  const control = useHostControl(host, incarnation, showAll);
  const { finish } = useFinish(host, control);
  return (
    <Page
      refresh={() => {
        control.updates.check();
        return host.refresh();
      }}
    >
      {host.phase === "usable" && (
        <>
          <Answer host={host} control={control} onDoctor={onDoctor} />
          <UpdateButton host={host} control={control} />
          <UpdateRow host={host} control={control} finish={finish} />
        </>
      )}
      <AutoUpdate host={host} control={control} />
      {host.phase === "connecting" ? (
        <Note>{`Connecting to ${host.name}…`}</Note>
      ) : host.phase === "offline" ? (
        <Note>{`Connect to ${host.name} to choose a version.`}</Note>
      ) : (
        control.updates.degrade === null && (
          <Versions
            control={control}
            showAll={showAll}
            onShowAll={setShowAll}
          />
        )
      )}
    </Page>
  );
}
