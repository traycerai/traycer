import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import type { SFSymbol } from "expo-symbols";
import { describeHostBusy } from "@/components/host/host-restart-copy";
import {
  hostOptionKindLabel,
  sandboxStateWord,
  sandboxWordYieldsToHealth,
} from "@/components/settings/host-scope/host-option-model";
import {
  formatArchitecture,
  formatHostVersion,
  formatPlatform,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { customNameFromIdentityDraft } from "@/components/settings/panels/host-overview-model";
import {
  newOverviewIncarnation,
  registerOverviewIncarnation,
} from "@/components/settings/panels/host-service-write-latch-store";
import { namedHostSessions } from "@/lib/host/named-host-sessions";
import type { HostPageTab } from "@/stores/settings/hosts-page-store";
import {
  HOST_FROZEN_WORD,
  HOST_SANDBOX_UPDATING_WORD,
} from "@traycer/protocol/host/host-status";
import { HostPortForwards, usePortForwards } from "../../../tools/ports";
import { Group, Note, Page, Row, type Remote } from "../../controls";
import { useBarButtons, useSettings, type BarButton } from "../../frame";
import { HostGate } from "../access";
import { useCell } from "../cell";
import { useFleet } from "../inventory";
import { SandboxHostGroups } from "../sandboxes/detail";
import { useSessionOpener } from "../sessions";
import { HostVariables } from "../shell";
import { useHostControl, type HostControl } from "./control";
import { DataPage } from "./data";
import { DiagnosticsPage } from "./diagnostics";
import { DoctorPage } from "./doctor";
import { EnvironmentGroup } from "./environment";
import { AboutGroup, copyValue, InstallGroup } from "./facts";
import { liveOf } from "./live";
import { NamesGroups } from "./names";
import { HostNotices, usePreviousAccount } from "./notices";
import { Dot, hostSymbol } from "./parts";
import { useOpenProviders } from "./providers";
import { RemovalGroup } from "./removal";
import { ServiceGroup, useServiceLatches } from "./service";
import { SimulatorsPage } from "./simulators";
import { useHost, type HostState } from "./state";
import { HostUpdateNeeded } from "./too-old";
import { useUpdateLatches } from "./updates";
import { UpdateButton, UpdatesPage } from "./versions";
import { useRename, useRestart } from "./work";

const SESSIONS_SHOWN = 3;

/** One computer or sandbox: its state, and every page about it. */
export function HostPage({
  hostId,
  name,
  tab,
  bar,
}: {
  hostId: string;
  name: string;
  /** The page to open over this one. */
  tab: HostPageTab;
  /** Bar buttons of the section this page stands in for. */
  bar: readonly BarButton[];
}) {
  const host = useHost(hostId, name);
  const [incarnation] = useState(newOverviewIncarnation);
  useEffect(() => registerOverviewIncarnation(incarnation), [incarnation]);
  const control = useHostControl(host, incarnation, false);
  useUpdateLatches(host, control.facts);
  useServiceLatches(host);
  const { push } = useSettings();
  const openProviders = useOpenProviders(hostId);
  useHostMenu(host, control, bar);

  const target = { hostId, name: host.name };
  const openDoctor = () =>
    push({ title: "Doctor", body: <DoctorPage {...target} /> });
  const pages: Readonly<Record<HostPageTab, (() => void) | null>> = {
    overview: null,
    updates: () =>
      push({
        title: "Updates",
        body: (
          <UpdatesPage
            {...target}
            incarnation={incarnation}
            onDoctor={openDoctor}
          />
        ),
      }),
    providers: openProviders,
    variables: () =>
      push({
        title: "Variables & shells",
        body: (
          <Page>
            <HostVariables target={host.target} />
          </Page>
        ),
      }),
    ports: () => push({ title: "Ports", body: <PortsPage {...target} /> }),
    simulators: () =>
      push({ title: "Simulators", body: <SimulatorsPage {...target} /> }),
    data: () => push({ title: "Data", body: <DataPage {...target} /> }),
    diagnostics: () =>
      push({ title: "Diagnostics", body: <DiagnosticsPage {...target} /> }),
  };
  const openTab = pages[tab];
  const landed = useRef(false);
  useEffect(() => {
    if (landed.current) return;
    landed.current = true;
    openTab?.();
  });

  const { option, item, remote, phase } = host;
  const sandbox = option?.sandbox ?? null;
  return (
    <Page refresh={host.refresh}>
      <Identity host={host} />
      {option?.health.state === "update-required" && (
        <HostUpdateNeeded hostId={hostId} />
      )}
      <HostNotices
        host={host}
        control={control}
        incarnation={incarnation}
        onDoctor={openDoctor}
      />
      <UpdateButton host={host} control={control} />
      {phase === "usable" && <Sessions host={host} />}
      <EnvironmentGroup host={host} />
      <SettingsLinks host={host} control={control} pages={pages} />
      {sandbox === null ? (
        <NamesGroups host={host} />
      ) : (
        <SandboxHostGroups hostId={hostId} />
      )}
      {item !== null && <AboutGroup item={item} />}
      {phase === "usable" && remote !== null ? (
        host.supports("host.getInstallationInfo") ||
        host.supports("host.service.status") ? (
          <>
            <InstallGroup host={host} control={control} />
            <ServiceGroup host={host} control={control} />
          </>
        ) : (
          <Note>{`Update ${host.name} to see its activity here.`}</Note>
        )
      ) : (
        <Note>
          {phase === "connecting"
            ? `Connecting to ${host.name}…`
            : `The install record and OS service are read from ${host.name}, so they need a connection.`}
        </Note>
      )}
      <RemovalGroup host={host} />
    </Page>
  );
}

function stateWord(option: HostScopeOption): string | null {
  const { sandbox } = option;
  if (sandbox === null) return option.health.label;
  const summary = sandbox.summary;
  if (
    summary?.updating === true &&
    (summary.state === "stopping" || summary.state === "starting")
  )
    return HOST_SANDBOX_UPDATING_WORD;
  return sandboxWordYieldsToHealth(option)
    ? option.health.label
    : sandboxStateWord(sandbox);
}

function busyWord(host: HostState): string | null {
  const { busy, sessions, breakdown } = host.busy;
  const { kind, label } = describeHostBusy({
    breakdown,
    busySessionCount: sessions,
    busy,
  });
  return kind === "named" && label !== null && label.endsWith(" working")
    ? label.slice(0, -" working".length)
    : label;
}

function Identity({ host }: { host: HostState }) {
  const { environments } = useSettings();
  const held = usePreviousAccount(host) !== null;
  const { option, row, hostId, name, namesakes } = host;
  if (option === null)
    return (
      <Group>
        <Row label={name} symbol="desktopcomputer" />
      </Group>
    );
  const { health, sandbox } = option;
  const stillLocal =
    row?.isStillLocal === true && environments.selected?.kind === "personal";
  const facts = [
    row?.isDuplicateName === true ? row.shortId : null,
    hostOptionKindLabel(option),
    stillLocal ? "Local" : null,
    held ? "Not started" : stateWord(option),
    sandbox?.frozen === true ? HOST_FROZEN_WORD : null,
    formatPlatform(option.platform),
    formatArchitecture(option.platform),
    formatHostVersion(host.status.data?.hostVersion ?? option.version),
    busyWord(host),
    !held && (health.state === "update-required" || health.tone !== "live")
      ? health.detail
      : null,
  ].filter((fact) => fact !== null && fact.length > 0);
  return (
    <Group
      footer={namesakes > 1 ? `${namesakes} hosts share this name` : undefined}
    >
      <Row
        label={name}
        detail={facts.join(" · ")}
        symbol={hostSymbol({
          kind: sandbox === null ? "computer" : "sandbox",
          platformLabel: formatPlatform(option.platform),
        })}
      >
        <Dot
          tone={
            held
              ? "idle"
              : (row?.dotTone ??
                (health.tone === "live"
                  ? "online"
                  : health.tone === "warn"
                    ? "idle"
                    : "offline"))
          }
        />
      </Row>
      {stillLocal && (
        <Row
          label={`Open ${name}'s settings`}
          symbol="gearshape"
          onPress={() => environments.select(hostId)}
        />
      )}
    </Group>
  );
}

function Sessions({ host }: { host: HostState }) {
  const [all, setAll] = useState(false);
  const opener = useSessionOpener(host.hostId);
  const { status } = host;
  const reported = status.failed ? null : (status.data?.sessions ?? null);
  const sessions = reported === null ? [] : namedHostSessions(reported);
  if (sessions.length === 0) return null;
  const shown = all ? sessions : sessions.slice(0, SESSIONS_SHOWN);
  return (
    <Group title={`Running sessions · ${sessions.length}`}>
      {shown.map((session) => (
        <Row
          key={session.key}
          label={session.name}
          symbol={session.kind === "chat" ? "bubble.left" : "terminal"}
          onPress={opener(session) ?? undefined}
        />
      ))}
      {shown.length < sessions.length && (
        <Row
          label={`Show all ${sessions.length}`}
          chevron={false}
          onPress={() => setAll(true)}
        />
      )}
    </Group>
  );
}

function SettingsLinks({
  host,
  control,
  pages,
}: {
  host: HostState;
  control: HostControl;
  pages: Readonly<Record<HostPageTab, (() => void) | null>>;
}) {
  const { environments, open } = useSettings();
  const fleet = useFleet();
  const { selected } = environments;
  const local =
    selected === null ||
    selected.kind === "local" ||
    host.row?.isStillLocal === true;
  const link = (
    page: HostPageTab,
    label: string,
    symbol: SFSymbol,
    detail: string | undefined,
    value: string | undefined,
  ) => (
    <Row
      label={label}
      detail={detail}
      value={value}
      symbol={symbol}
      onPress={pages[page] ?? undefined}
    />
  );
  const { remote } = host;
  return (
    <Group title={`Settings for ${host.name}`}>
      {link(
        "updates",
        "Updates",
        "arrow.down.circle",
        undefined,
        control.updates.updatable ?? undefined,
      )}
      {!local &&
        link(
          "providers",
          "Providers",
          "square.grid.2x2",
          "CLI paths and overrides",
          undefined,
        )}
      {!local &&
        link(
          "variables",
          "Variables & shells",
          "terminal",
          "Variables and shell overrides",
          undefined,
        )}
      <Row
        label="Worktrees"
        detail="Worktrees Traycer created"
        symbol="arrow.triangle.branch"
        onPress={() => {
          fleet.viewed.set(host.hostId);
          open("worktrees", null);
        }}
      />
      {remote === null ? (
        link("ports", "Ports", "network", undefined, undefined)
      ) : (
        <PortsLink remote={remote} onPress={pages.ports ?? undefined} />
      )}
      {remote !== null && host.supports("simulator.instances") ? (
        <SimulatorsLink
          remote={remote}
          onPress={pages.simulators ?? undefined}
        />
      ) : (
        link("simulators", "Simulators", "iphone", undefined, undefined)
      )}
      {link("data", "Data", "internaldrive", undefined, undefined)}
      {link("diagnostics", "Diagnostics", "stethoscope", undefined, undefined)}
    </Group>
  );
}

const count = (value: number) => (value === 0 ? undefined : String(value));

function PortsLink({
  remote,
  onPress,
}: {
  remote: Remote;
  onPress: (() => void) | undefined;
}) {
  const { lists } = usePortForwards(remote);
  return (
    <Row
      label="Ports"
      symbol="network"
      value={
        lists === null
          ? undefined
          : count(lists.owned.length + lists.held.length)
      }
      onPress={onPress}
    />
  );
}

function SimulatorsLink({
  remote,
  onPress,
}: {
  remote: Remote;
  onPress: (() => void) | undefined;
}) {
  const { data } = useCell(liveOf(remote).simulators);
  return (
    <Row
      label="Simulators"
      symbol="iphone"
      value={count(data?.instances.length ?? 0)}
      onPress={onPress}
    />
  );
}

function PortsPage({ hostId, name }: { hostId: string; name: string }) {
  const { computer } = useSettings();
  const host = useHost(hostId, name);
  return (
    <Page refresh={host.refresh}>
      <HostGate target={host.target}>
        {(remote) => (
          <HostPortForwards
            computer={computer}
            remote={remote}
            hostName={host.name}
            canEdit={host.canEdit}
          />
        )}
      </HostGate>
    </Page>
  );
}

function useHostMenu(
  host: HostState,
  control: HostControl,
  bar: readonly BarButton[],
) {
  const { push } = useSettings();
  const restart = useRestart(host);
  const rename = useRename(host);
  const { hostId, name, canEdit } = host;
  const { pending } = control;
  const identity = host.identity.data;
  const nameWritable =
    canEdit && !pending && host.supports("host.identity.set");

  // A refused name comes back in the field it was typed in.
  const askName = (draft: string) =>
    Alert.prompt(
      `Rename ${name}`,
      undefined,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Rename",
          onPress: (typed: string | undefined) => {
            const next = typed ?? "";
            void rename(customNameFromIdentityDraft(next)).then((renamed) => {
              if (!renamed) askName(next);
            });
          },
        },
      ],
      "plain-text",
      draft,
    );
  const action = (
    label: string,
    symbol: SFSymbol,
    disabled: boolean,
    onPress: () => void,
  ) => ({
    label,
    symbol,
    disabled,
    onPress,
    checked: false,
    destructive: false,
  });
  useBarButtons(
    "right",
    host.phase !== "usable"
      ? bar
      : [
          ...bar,
          {
            label: "Host actions",
            symbol: "ellipsis",
            disabled: false,
            onPress: () => undefined,
            menu: [
              host.identity.failed && identity === null
                ? action("Retry name", "arrow.clockwise", false, () => {
                    host.retry();
                    void host.identity.refresh();
                  })
                : action(
                    "Rename…",
                    "pencil",
                    !nameWritable || identity === null,
                    () => askName(identity?.effectiveName ?? name),
                  ),
              action(
                "Restart host",
                "arrow.clockwise",
                !canEdit || pending || !host.supports("host.restart"),
                restart,
              ),
              action(
                "Run doctor",
                "stethoscope",
                !host.supports("host.doctor"),
                () =>
                  push({
                    title: "Doctor",
                    body: <DoctorPage hostId={hostId} name={name} />,
                  }),
              ),
              ...(identity?.customName && canEdit
                ? [
                    action(
                      "Reset name to default",
                      "arrow.uturn.backward",
                      !nameWritable,
                      () => void rename(null),
                    ),
                  ]
                : []),
              action("Copy host ID", "doc.on.doc", false, () =>
                copyValue(hostId, "Copied host ID"),
              ),
            ],
          },
        ],
  );
}
