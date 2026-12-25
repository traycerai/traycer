import { useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import {
  fetchTeamChatAutoArchiveViaHttp,
  putTeamChatAutoArchiveViaHttp,
  TEAM_CHAT_AUTO_ARCHIVE_IDLE_SECONDS,
  type TeamChatAutoArchiveRecord,
  type TeamChatAutoArchiveSetRequest,
} from "@traycer-clients/shared/host-client/team-chat-auto-archive";
import { STORAGE } from "@/components/settings/environment/storage-page.definitions";
import {
  CHAT_AUTO_ARCHIVE_ON_FOOTNOTE,
  chatAutoArchiveDefaultIdleSeconds,
} from "@/components/settings/panels/chat-auto-archive-copy";
import type { AccountReads } from "../../accountReads";
import { rowOf } from "../../app/definition";
import { Group, Row, Toggle } from "../../controls";
import type { Environment } from "../../environments";
import { useSettings } from "../../frame";
import { Cell, useCell } from "../cell";
import { sandboxAccess } from "../fleet";
import { useFleet } from "../inventory";
import { mayEdit } from "../shell/values";
import { IdleTime } from "./idle";

const row = STORAGE.definitions.chatAutoArchive;
const bounds = TEAM_CHAT_AUTO_ARCHIVE_IDLE_SECONDS;

type Saved = { readonly record: TeamChatAutoArchiveRecord | null };

/** Every computer of the team follows it; off until the team saves one. */
export function TeamAutoArchive({ environment }: { environment: Environment }) {
  const { account } = useSettings();
  const listed = useCell(useFleet().environments).data;
  const teamId =
    listed?.find((held) => held.environmentId === environment.id)?.ownerId ??
    null;
  return account === null || teamId === null ? null : (
    <TeamPolicy
      key={teamId}
      account={account}
      teamId={teamId}
      canEdit={mayEdit(environment)}
    />
  );
}

async function readPolicy(
  account: AccountReads,
  teamId: string,
): Promise<Saved> {
  const { baseUrl, bearer, proxy } = await sandboxAccess(account);
  const answer = await fetchTeamChatAutoArchiveViaHttp(
    baseUrl,
    bearer,
    proxy,
    account.cloud.transport,
    teamId,
  );
  if (answer.kind !== "ok") throw new Error(answer.kind);
  return { record: answer.record };
}

async function savePolicy(
  account: AccountReads,
  teamId: string,
  request: TeamChatAutoArchiveSetRequest,
): Promise<Saved> {
  const { baseUrl, bearer, proxy } = await sandboxAccess(account);
  const answer = await putTeamChatAutoArchiveViaHttp(
    baseUrl,
    bearer,
    proxy,
    account.cloud.transport,
    teamId,
    request,
  );
  if (answer.kind !== "ok") throw new Error(answer.kind);
  return { record: answer.record };
}

const off: TeamChatAutoArchiveSetRequest = {
  enabled: false,
  includeUserCreated: false,
  idleSeconds: chatAutoArchiveDefaultIdleSeconds(bounds),
};

function TeamPolicy({
  account,
  teamId,
  canEdit,
}: {
  account: AccountReads;
  teamId: string;
  canEdit: boolean;
}) {
  const cell = useMemo(
    () => new Cell(() => readPolicy(account, teamId), null),
    [account, teamId],
  );
  const reading = useCell(cell);
  const [newest, setNewest] = useState<TeamChatAutoArchiveSetRequest | null>(
    null,
  );
  const unsettled = useRef<TeamChatAutoArchiveSetRequest | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const { data } = reading;
  const current = newest ?? data?.record ?? off;
  const disabled = !canEdit || data === null;

  // The last write wins on the server, so writes go in the order they were
  // made and the row shows the newest one until it has settled.
  function save(change: Partial<TeamChatAutoArchiveSetRequest>) {
    const { enabled, includeUserCreated, idleSeconds } =
      unsettled.current ?? current;
    const next = { enabled, includeUserCreated, idleSeconds, ...change };
    unsettled.current = next;
    setNewest(next);
    queue.current = queue.current.then(async () => {
      try {
        const saved = await savePolicy(account, teamId, next);
        cell.set(() => saved);
      } catch {
        Alert.alert("Couldn't save the auto-archive setting.");
      }
      if (unsettled.current !== next) return;
      unsettled.current = null;
      setNewest(null);
    });
  }

  return (
    <Group footer={current.enabled ? CHAT_AUTO_ARCHIVE_ON_FOOTNOTE : undefined}>
      <Toggle
        {...rowOf(row)}
        value={current.enabled}
        disabled={disabled}
        onChange={(enabled) => save({ enabled })}
      />
      {reading.failed && data === null && (
        <Row
          label="Couldn't read this setting."
          detail="Retry"
          symbol="arrow.clockwise"
          chevron={false}
          busy={reading.loading}
          onPress={() => void reading.refresh()}
        />
      )}
      {current.enabled && (
        <IdleTime
          key={current.idleSeconds}
          seconds={current.idleSeconds}
          bounds={bounds}
          disabled={disabled}
          onCommit={(idleSeconds) => save({ idleSeconds })}
        />
      )}
      {current.enabled && (
        <Toggle
          label="Include agents members started"
          value={current.includeUserCreated}
          disabled={disabled}
          onChange={(includeUserCreated) => save({ includeUserCreated })}
        />
      )}
    </Group>
  );
}
