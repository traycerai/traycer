import { useState, type ReactNode } from "react";
import { StyleSheet, Text } from "react-native";
import {
  sandboxHostVouches,
  sandboxSecretsReadiness,
} from "@/components/hosts/sandbox-card-model";
import { formatRelativeTimestamp } from "@/lib/relative-time";
import {
  sandboxCardEgressEventLines,
  type SandboxEgressEventLine,
} from "@/lib/sandboxes/sandbox-egress-event-line";
import {
  SANDBOX_STAND_IN_CLAUSE,
  sandboxGitHubReadLines,
  sandboxGrantViews,
  sandboxHasBrokeredGrant,
  sandboxRouteAddresses,
  type SandboxGrantView,
} from "@/lib/sandboxes/sandbox-grants-view";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useAppearance } from "../../../appearance";
import { Group, Row } from "../../controls";
import { useCell } from "../cell";
import { useScopeHosts } from "../inventory";
import { useNetwork, usePolicyStatus } from "./egress";
import { useOpenSection, useSandboxService, type RowView } from "./model";
import { useDotColor } from "./parts";
import { grantsKey } from "./service";

const GRANTS_SHOWN = 10;

type Tone = "good" | "plain" | "warning";

/**
 * The secrets a sandbox may use and where each can go, the network policy it
 * enforces, and what its network lately refused or closed.
 */
export function SecretsGroups({
  row,
  view,
  now,
}: {
  row: SandboxSummary;
  view: RowView;
  now: number;
}) {
  const service = useSandboxService();
  const open = useOpenSection(view.input.credits);
  const cell = service.grants.of(grantsKey(row));
  const grants = useCell(cell);
  const { hosts } = useScopeHosts();
  const [all, setAll] = useState(false);

  // Its host's last report stands only while the host can be reached.
  const health = hosts.find((host) => host.hostId === row.hostId)?.health.state;
  const vouched = health !== undefined && sandboxHostVouches(health);
  const awake = row.state === "awake" && !row.frozen;
  const reports = row.phase !== null;
  const network = useNetwork(awake && reports ? row.hostId : null);
  const policy = usePolicyStatus(
    vouched && row.phase === "ready" ? network.applied : null,
    cell,
    grants,
  );

  const summary = grants.data?.summary ?? null;
  if (!reports && summary === null) return null;
  const readiness =
    health === undefined
      ? null
      : sandboxSecretsReadiness(row.state, row.frozen, row, health);
  const views =
    summary === null
      ? []
      : sandboxGrantViews(summary, vouched ? row.routes : null);
  const shown = all ? views : views.slice(0, GRANTS_SHOWN);
  const about = [
    ...(summary !== null && sandboxHasBrokeredGrant(summary)
      ? [SANDBOX_STAND_IN_CLAUSE]
      : []),
    ...sandboxGitHubReadLines(summary?.github ?? null, grants.failed, false),
  ];
  const lines = sandboxCardEgressEventLines(network.events);
  const addresses = sandboxRouteAddresses(summary);
  const revision =
    policy === "applied" && network.applied !== null
      ? `Last confirmed revision ${network.applied.policyRevision}`
      : policy === "pending" && summary?.policyTarget !== undefined
        ? `Waiting for revision ${summary.policyTarget.policyRevision}`
        : "Unconfirmed";
  return (
    <>
      <Group
        title="Secrets"
        footer={about.length === 0 ? null : about.join("\n")}
      >
        {summary === null && grants.failed && (
          <Row
            label="Couldn't load this sandbox's secrets"
            detail="Try again"
            symbol="arrow.clockwise"
            chevron={false}
            busy={grants.loading}
            onPress={() => void grants.refresh()}
          />
        )}
        {readiness !== null && (
          <Row
            label="Status"
            detail={
              <Line
                tone={
                  readiness.tone === "ready"
                    ? "good"
                    : readiness.tone === "degraded"
                      ? "warning"
                      : "plain"
                }
              >
                {readiness.text}
              </Line>
            }
          />
        )}
        {summary !== null && views.length === 0 && (
          <Row label="No secrets are granted to this sandbox." />
        )}
        {shown.map((grant) => (
          <Grant key={grant.secretName} grant={grant} />
        ))}
        {shown.length < views.length && (
          <Row
            label={`Show all ${views.length}`}
            chevron={false}
            onPress={() => setAll(true)}
          />
        )}
        {awake && reports && <Row label="Network policy" detail={revision} />}
        {open !== null && (
          <Row label="Manage" onPress={() => open("secrets")} />
        )}
      </Group>
      {lines.length > 0 && (
        <Group title="Recent network events">
          {lines.map((line) => (
            <NetworkEvent
              key={line.id}
              line={line}
              address={
                line.route === null ? null : (addresses.get(line.route) ?? null)
              }
              now={now}
            />
          ))}
        </Group>
      )}
    </>
  );
}

function Grant({
  grant: { secretName, modeLine, via, source, routes, rotation },
}: {
  grant: SandboxGrantView;
}) {
  return (
    <Row
      label={secretName}
      detail={
        <>
          <Line tone="plain">
            {[modeLine, via, source]
              .filter((part) => part !== null)
              .join(" · ")}
          </Line>
          {routes.map(({ route, address, readiness, readinessText }) => (
            <Line key={route} tone="plain">
              {address}
              {readinessText !== null && (
                <>
                  {" · "}
                  <Line
                    tone={
                      readiness === "ready"
                        ? "good"
                        : readiness === "unavailable"
                          ? "warning"
                          : "plain"
                    }
                  >
                    {readinessText}
                  </Line>
                </>
              )}
            </Line>
          ))}
          {rotation !== null && (
            <Line
              tone={
                rotation.tone === "success"
                  ? "good"
                  : rotation.tone === "warning"
                    ? "warning"
                    : "plain"
              }
            >
              {rotation.text}
            </Line>
          )}
        </>
      }
    />
  );
}

function NetworkEvent({
  line: { tone, headline, description, at, reportedBySandbox },
  address,
  now,
}: {
  line: SandboxEgressEventLine;
  /** Where its route goes, where the secrets say. */
  address: string | null;
  now: number;
}) {
  return (
    <Row
      label={headline}
      detail={
        <>
          <Line tone={tone === "notice" ? "plain" : "warning"}>
            {description}
          </Line>
          <Line tone="plain">
            {[
              address,
              formatRelativeTimestamp(at, now),
              reportedBySandbox ? "reported by the sandbox" : null,
            ]
              .filter((part) => part !== null)
              .join(" · ")}
          </Line>
        </>
      }
    />
  );
}

function Line({ tone, children }: { tone: Tone; children: ReactNode }) {
  const { colors } = useAppearance();
  const color = useDotColor();
  return (
    <Text
      style={[
        styles.line,
        {
          color:
            tone === "good"
              ? color("awake")
              : tone === "warning"
                ? color("warning")
                : colors.muted,
        },
      ]}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  line: { fontSize: 13, lineHeight: 18 },
});
