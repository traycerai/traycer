import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import {
  abbreviateIdentifier,
  deriveAboutThisHost,
} from "@/components/settings/panels/host-overview-installation-model";
import {
  describeOverviewDegrade,
  overviewMethodDegrade,
} from "@/components/settings/panels/host-overview-model";
import {
  formatInstallDate,
  formatSource,
} from "@/components/settings/panels/host-settings-panel-model";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { copyText } from "../../../../native/clipboard";
import { toast } from "../../../shell/toast";
import { Group, Note, Row } from "../../controls";
import type { HostControl } from "./control";
import type { HostState } from "./state";

export function copyValue(value: string, copied: string) {
  void copyText(value).then(
    () => toast({ message: copied, tone: "success" }),
    (error: Error) => toast({ message: error.message, tone: "error" }),
  );
}

/** What the account holds about a computer, connected or not. */
export function AboutGroup({ item }: { item: HostListItem }) {
  const about = deriveAboutThisHost({ item, nowMs: Date.now() });
  return (
    <Group
      title="About this host"
      anchor={HOST_OVERVIEW.definitions.installationTab.anchor}
    >
      <Row
        label="Host ID"
        value={abbreviateIdentifier(about.hostId)}
        symbol="doc.on.doc"
        chevron={false}
        onPress={() => copyValue(about.hostId, "Copied host ID")}
      />
      <Row label="Added to account" value={about.addedToAccount} />
      <Row label="Last seen" value={about.lastSeen} />
      <Row label="Last reported version" value={about.lastReportedVersion} />
      <Row label="Platform" value={about.platform} />
    </Group>
  );
}

const UNSIGNED_SIGNATURE_KEY_ID = "local-file:unsigned";

export function InstallGroup({
  host,
  control,
}: {
  host: HostState;
  control: HostControl;
}) {
  const degrade = overviewMethodDegrade(
    host.supports("host.getInstallationInfo"),
  );
  if (degrade !== null)
    return <Note>{describeOverviewDegrade(degrade, host.name)}</Note>;
  const reading = control.facts.installation;
  const record =
    reading.data?.status === "managed" ? reading.data.installRecord : null;
  if (record === null)
    return (
      <Group title="Install record">
        <Row
          label={
            reading.failed
              ? `Couldn't read ${host.name}'s installation record.`
              : reading.data === null
                ? "Reading install record…"
                : `${host.name} is running from a checkout or an unpacked tree, so it has no installation record.`
          }
        />
      </Group>
    );
  const { archiveSha256: sha, signatureVerifiedAt: verifiedAt } = record;
  return (
    <Group title="Install record">
      <Row
        label="Version"
        value={`v${record.runtimeVersion ?? record.version}`}
      />
      {record.runtimeVersion !== null &&
        record.runtimeVersion !== record.version && (
          <Row label="Build" value={record.version} />
        )}
      <Row label="Source" value={formatSource(record.source)} />
      <Row label="Installed" value={formatInstallDate(record.installedAt)} />
      <Row
        label="Verification"
        detail={
          record.signatureKeyId === UNSIGNED_SIGNATURE_KEY_ID
            ? "Unsigned local build"
            : verifiedAt === null
              ? "Unverified"
              : `Verified ${formatInstallDate(verifiedAt)}`
        }
      />
      {sha !== null && sha.length > 0 && (
        <Row
          label="SHA-256"
          value={abbreviateIdentifier(sha)}
          symbol="doc.on.doc"
          chevron={false}
          onPress={() => copyValue(sha, "Copied SHA-256")}
        />
      )}
      <Row label="Platform" value={`${record.platform}/${record.arch}`} />
    </Group>
  );
}
