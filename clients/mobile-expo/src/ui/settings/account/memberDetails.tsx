import { useState } from "react";
import { Alert } from "react-native";
import type { EnvironmentHistoryResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  DETAILS_LOAD_FAILED,
  detailsTime,
} from "@/components/settings/details/details-copy";
import { serializeDetailsExport } from "@/components/settings/details/details-export";
import type { DetailsSubject } from "@/lib/settings-details-entry";
import { readConfigurationHistory } from "@traycer-clients/shared/environment/configuration-hosts";
import { shareText } from "../../../native/files";
import { Group, Note, Page, Pending, Row, useReading } from "../controls";
import type { SettingsFrame } from "../frame";

const TITLE = "Member details";

/** What the account's computers have done with the change. */
function deliverySummary({ hostStates }: EnvironmentHistoryResponse): string {
  const used = hostStates.filter((host) => host.state !== "not_used");
  const refused = (state: string) =>
    state === "not_applied" || state === "failed";
  const failed = used.find((host) => refused(host.state));
  if (failed !== undefined) {
    const count = used.filter(
      (host) => host.hostId === failed.hostId && refused(host.state),
    ).length;
    return `${count} not applied on ${failed.hostName}`;
  }
  const applying = used.find((host) => host.state !== "applied");
  if (applying !== undefined) return `Applying on ${applying.hostName}…`;
  const count = new Set(used.map((host) => host.hostId)).size;
  if (count === 0) return "Not on any host";
  return count === 1 ? "Applied on 1 host" : `Applied on ${count} hosts`;
}

/**
 * The role a member holds, since when, and who changed it. History carries no
 * roles, so the role is the one the members list shows. Null when the history
 * says nothing about this person.
 */
export function memberNow(
  answer: EnvironmentHistoryResponse,
  roleLabel: string | null,
): string | null {
  if (answer.readerScope === "status_only") return deliverySummary(answer);
  const latest = answer.entries.toSorted((a, b) => b.at - a.at).at(0);
  if (latest === undefined) return null;
  if (latest.operation === "delete") return "Removing";
  if (roleLabel === null) return null;
  const since = `${roleLabel} since ${detailsTime(latest.at)}`;
  return latest.actor === null
    ? since
    : `${since}, changed by ${latest.actor.label}`;
}

/** Every part but values, which the account service never sends. */
function diagnostics(
  answer: EnvironmentHistoryResponse,
  subject: DetailsSubject,
  roleLabel: string | null,
): string {
  const statusOnly = answer.readerScope === "status_only";
  return serializeDetailsExport({
    subject,
    title: TITLE,
    exportedAt: Date.now(),
    status: {
      summary: memberNow(answer, roleLabel) ?? "",
      currentVersion: null,
      changedBy: null,
      changedAt: null,
      reason: null,
      hosts: statusOnly
        ? answer.hostStates.map((host) => ({
            hostId: host.hostId,
            name: host.hostName,
            item: null,
            state: host.state,
            reason: host.reason,
            at: host.at,
            lastReportedAt: host.lastReportedAt,
            recovery: null,
          }))
        : [],
    },
    history: {
      readerScope: answer.readerScope,
      entries: answer.entries.map((entry) => ({ ...entry, hosts: [] })),
    },
  });
}

/** Opens a member's details. No `member` is the team's role change as a whole. */
export function openMemberDetails(
  frame: SettingsFrame,
  environmentId: string,
  member: { readonly userId: string; readonly roleLabel: string } | null,
) {
  frame.push({
    title: TITLE,
    body: (
      <MemberDetails
        frame={frame}
        environmentId={environmentId}
        userId={member?.userId ?? ""}
        roleLabel={member?.roleLabel ?? null}
      />
    ),
  });
}

/** A member's current role and the changes the reader may see. */
function MemberDetails({
  frame,
  environmentId,
  userId,
  roleLabel,
}: {
  frame: SettingsFrame;
  environmentId: string;
  userId: string;
  roleLabel: string | null;
}) {
  const [saving, setSaving] = useState(false);
  const { account } = frame;
  const read = async () => {
    if (account === null) throw new Error("Sign in again.");
    return readConfigurationHistory(account.cloud, {
      environmentId,
      subject: { kind: "member", key: userId },
    });
  };
  const reading = useReading(`member/${environmentId}/${userId}`, read);
  const answer = reading.data;
  if (answer === null)
    return (
      <Page>
        {reading.failed ? (
          <Group>
            <Row
              label={DETAILS_LOAD_FAILED}
              value="Retry"
              chevron={false}
              onPress={() => void reading.refresh()}
            />
          </Group>
        ) : (
          <Pending label="details" reading={reading} />
        )}
      </Page>
    );
  const now = memberNow(answer, roleLabel);
  // The export reads again, so it holds only what the reader may still see.
  const save = () => {
    setSaving(true);
    void read()
      .then((fresh) =>
        shareText({
          name: "traycer-settings-diagnostics.json",
          text: diagnostics(
            fresh,
            { environmentId, kind: "member", key: userId },
            roleLabel,
          ),
        }),
      )
      .catch(() => Alert.alert("Couldn't save diagnostics", "Try again."))
      .finally(() => setSaving(false));
  };
  return (
    <Page refresh={reading.refresh}>
      <Note>Reading details never wakes a host or spends credits.</Note>
      {now !== null && (
        <Group title="Now">
          <Row label={now} />
        </Group>
      )}
      {answer.readerScope !== "status_only" && (
        <Group
          title="History"
          footer={
            answer.readerScope === "own"
              ? "Your changes and their current status."
              : undefined
          }
        >
          {answer.entries.length === 0 ? (
            <Row label="No history kept for this yet." />
          ) : (
            answer.entries.map((entry) => (
              <Row
                key={`${entry.at}:${entry.operation}:${entry.outcome}`}
                label={
                  entry.outcome === ""
                    ? entry.operation
                    : `${entry.operation} · ${entry.outcome}`
                }
                detail={`${entry.actor?.label ?? "Traycer"} · ${detailsTime(entry.at)}`}
              />
            ))
          )}
        </Group>
      )}
      <Group footer="Save diagnostics without values. You choose whether to share the file with support.">
        <Row
          label="Save diagnostics"
          symbol="square.and.arrow.up"
          chevron={false}
          busy={saving}
          onPress={save}
        />
      </Group>
    </Page>
  );
}
