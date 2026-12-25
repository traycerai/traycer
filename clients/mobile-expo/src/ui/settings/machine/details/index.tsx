import { useState, type ReactNode } from "react";
import { FlatList } from "react-native";
import {
  DETAILS_LOAD_FAILED,
  detailsRecoveryLabel,
  detailsTime,
} from "@/components/settings/details/details-copy";
import type {
  DetailsHistory,
  DetailsRecovery,
  DetailsSubject,
} from "@/lib/settings-details-entry";
import { toast } from "../../../shell/toast";
import {
  Card,
  Group,
  Note,
  Page,
  Pending,
  Row,
  useListProps,
  useReading,
} from "../../controls";
import { useSettings } from "../../frame";
import {
  historyLines,
  hostStateLine,
  readEvidence,
  shareDiagnostics,
  type SettingsEvidence,
} from "./entry";

/** Saves a setting's diagnostics, and says why when that fails. */
export function useShareDiagnostics() {
  const { account } = useSettings();
  const [sharing, setSharing] = useState(false);
  const share = async (subject: DetailsSubject, title: string) => {
    setSharing(true);
    try {
      await shareDiagnostics(account, subject, title);
    } catch (error) {
      if (error instanceof Error)
        toast({ message: error.message, tone: "error" });
    } finally {
      setSharing(false);
    }
  };
  return { sharing, share };
}

/**
 * Where one setting stands on each computer, its history and its diagnostics.
 * `children` are the setting's own actions, which never wait for that read; a
 * null `subject` shows them alone.
 */
export function SettingsDetails({
  subject,
  title,
  onRecover,
  children,
}: {
  subject: DetailsSubject | null;
  title: string;
  onRecover: (recovery: DetailsRecovery) => void;
  children: ReactNode;
}) {
  const { account, push } = useSettings();
  const { sharing, share } = useShareDiagnostics();
  const reading = useReading(
    subject === null
      ? ""
      : JSON.stringify([subject.environmentId, subject.kind, subject.key]),
    subject === null ? null : () => readEvidence(account, subject),
  );
  const { data, failed, refresh } = reading;
  return (
    <Page refresh={refresh}>
      <Note>Reading details never wakes a host or spends credits.</Note>
      {failed && (
        <Group>
          <Row
            label={DETAILS_LOAD_FAILED}
            detail="Retry"
            symbol="arrow.clockwise"
            chevron={false}
            onPress={() => void refresh()}
          />
        </Group>
      )}
      {data !== null && <Now evidence={data} onRecover={onRecover} />}
      {data === null && !failed && subject !== null && (
        <Pending label="details" reading={reading} />
      )}
      {children}
      {data !== null && subject !== null && (
        <Group footer="Save diagnostics without values. You choose whether to share the file with support.">
          {data.history.readerScope !== "status_only" && (
            <Row
              label="History"
              symbol="clock"
              onPress={() =>
                push({
                  title: "History",
                  body: <History history={data.history} />,
                })
              }
            />
          )}
          <Row
            label="Save diagnostics"
            symbol="square.and.arrow.up"
            chevron={false}
            busy={sharing}
            onPress={() => void share(subject, title)}
          />
        </Group>
      )}
    </Page>
  );
}

function Now({
  evidence,
  onRecover,
}: {
  evidence: SettingsEvidence;
  onRecover: (recovery: DetailsRecovery) => void;
}) {
  const { status } = evidence;
  return (
    <Group title="Now">
      <Row
        label={status.summary}
        detail={
          status.changedAt === null
            ? undefined
            : `Last change ${detailsTime(status.changedAt)}`
        }
      />
      {status.hosts.map((host, index) => {
        const { recovery } = host;
        return (
          <Row
            key={`${host.hostId}:${index}`}
            label={host.name}
            detail={
              recovery === null
                ? hostStateLine(host)
                : `${hostStateLine(host)}\n${detailsRecoveryLabel(recovery, host.name)}`
            }
            onPress={recovery === null ? undefined : () => onRecover(recovery)}
          />
        );
      })}
    </Group>
  );
}

function History({ history }: { history: DetailsHistory }) {
  const props = useListProps();
  const { entries, readerScope } = history;
  return (
    <FlatList
      {...props}
      data={entries}
      keyExtractor={(entry, index) => `${entry.at}:${index}`}
      ListHeaderComponent={
        readerScope === "own" ? (
          <Note>{"Your changes and their current status.\n"}</Note>
        ) : undefined
      }
      ListEmptyComponent={<Note>No history kept for this yet.</Note>}
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === entries.length - 1}>
          <Row {...historyLines(item)} />
        </Card>
      )}
    />
  );
}
