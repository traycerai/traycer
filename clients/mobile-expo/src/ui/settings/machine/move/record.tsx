import { useEffect, useMemo, useRef, useState } from "react";
import { readConfigurationHostList } from "@traycer-clients/shared/environment/configuration-hosts";
import { stillLocalFromPlanes } from "@/components/settings/move/cohort-rows";
import {
  NO_MOVE_SHEET_ACCEPTANCE,
  RETROSPECTIVE_APPLIED_ON,
  RETROSPECTIVE_DISCLOSURE,
  RETROSPECTIVE_GOT_IT,
  RETROSPECTIVE_MOVE_TO_PERSONAL,
  RETROSPECTIVE_RECORD_LINE,
  RETROSPECTIVE_SHARED_FROM_ROOM,
  RETROSPECTIVE_SHARED_IN_USE,
  RETROSPECTIVE_STILL_ON_THIS_COMPUTER,
  RETROSPECTIVE_STOP_SHARING,
  retrospectiveEvidenceLine,
  retrospectiveTitle,
} from "@/components/settings/move/retrospective-copy";
import {
  appliedOnHostNames,
  roomSharedLine,
  sharedInUseFromItems,
} from "@/components/settings/move/review-inventory";
import {
  planesFromStatus,
  planesHaveSharedUnrecorded,
  planesOfferStopSharing,
} from "@/components/settings/move/status-planes";
import type { AccountReads } from "../../accountReads";
import { Group, Note, Row, rpc, type Remote } from "../../controls";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { sayFailed } from "../hosts/failed";
import { liveOf, type Answer } from "../hosts/live";
import { useHost, type HostState } from "../hosts/state";
import { usePersonal, useScopeHosts } from "../inventory";
import { MovePage } from "./index";
import { Hero, Loading, Step, useAsked, useKeptRemote } from "./parts";
import { StopSharing } from "./stop";

/** Opens the record of what an earlier version shared from one computer. */
export function useOpenRecord(): (hostId: string, name: string) => void {
  const { present } = useSettings();
  return (hostId, name) =>
    present({
      title: "",
      detents: [1],
      body: <RecordPage hostId={hostId} name={name} />,
    });
}

/** The record, then the stop or the move it leads to in the same sheet. */
function RecordPage({ hostId, name }: { hostId: string; name: string }) {
  const { account, back } = useSettings();
  const host = useHost(hostId, name);
  const remote = useKeptRemote(host.remote);
  const [next, setNext] = useState<"stop" | "move" | null>(null);
  if (next === "move")
    return <MovePage hostId={hostId} name={host.name} signIn={null} />;
  if (next === "stop")
    return <StopSharing host={host} signIn={null} onClose={back} />;
  return (
    <Record
      host={host}
      remote={remote}
      account={account}
      onNext={setNext}
      onClose={back}
    />
  );
}

const NO_EVIDENCE = { version: null, at: null };

/** When the upload happened, as the computer itself recorded it. */
async function readEvidence(remote: Remote, served: boolean) {
  if (!served) return NO_EVIDENCE;
  const review = await rpc(remote, "environment.review", {}).catch(() => null);
  return review !== null && "evidence" in review
    ? review.evidence
    : NO_EVIDENCE;
}

function useAppliedOn(account: AccountReads | null): readonly string[] {
  const { environmentId } = usePersonal(useScopeHosts().hosts);
  const read = useAsked(
    useMemo(
      () =>
        account === null || environmentId === null
          ? null
          : async () =>
              appliedOnHostNames(
                (await readConfigurationHostList(account.cloud, environmentId))
                  .hosts,
              ),
      [account, environmentId],
    ),
  );
  return read.data ?? [];
}

function sharedWithoutAsking(status: Answer<"environment.status">) {
  const planes = planesFromStatus(status);
  return planes !== null && planesHaveSharedUnrecorded(planes);
}

function Record({
  host,
  remote,
  account,
  onNext,
  onClose,
}: {
  host: HostState;
  remote: Remote | null;
  account: AccountReads | null;
  onNext: (next: "stop" | "move") => void;
  onClose: () => void;
}) {
  const { open } = useSettings();
  const { data: status } = useCell(
    remote === null ? null : liveOf(remote).placement,
  );
  const served = host.supports("environment.review");
  const evidence = useAsked(
    useMemo(
      () => (remote === null ? null : () => readEvidence(remote, served)),
      [remote, served],
    ),
  ).data;
  const appliedOn = useAppliedOn(account);
  const over = status !== null && !sharedWithoutAsking(status);
  useEffect(() => {
    if (over) onClose();
  }, [over, onClose]);

  const note = (event: "shown" | "acknowledged") => {
    if (remote === null) return;
    rpc(remote, "environment.review.record", { event }).catch(
      (error: unknown) => sayFailed(error, "Couldn't record the sheet."),
    );
  };
  const ready = evidence !== null && status !== null && !over;
  const shown = useRef(false);
  useEffect(() => {
    if (!ready || shown.current) return;
    shown.current = true;
    note("shown");
  });

  const planes = status === null ? null : planesFromStatus(status);
  const items = status?.items ?? [];
  const inUse = sharedInUseFromItems(items);
  const files = roomSharedLine(planes, items);
  const stillLocal = planes === null ? [] : stillLocalFromPlanes(planes);
  return (
    <Step
      title=""
      leave={{ label: "Close", onPress: onClose }}
      locked={false}
      main={{
        label: RETROSPECTIVE_GOT_IT,
        busy: false,
        disabled: false,
        onPress: () => {
          note("acknowledged");
          onClose();
        },
      }}
      problem={null}
    >
      <Hero
        symbol="clock.arrow.circlepath"
        title={retrospectiveTitle(host.name)}
        detail={retrospectiveEvidenceLine(evidence ?? NO_EVIDENCE)}
      />
      <Note>{RETROSPECTIVE_RECORD_LINE}</Note>
      <Note>{NO_MOVE_SHEET_ACCEPTANCE}</Note>
      {!ready && <Loading label="Reading what was shared…" />}
      {inUse.length > 0 && (
        <Group title={RETROSPECTIVE_SHARED_IN_USE}>
          {inUse.map((item) => (
            <Row
              key={item.id}
              label={item.label}
              detail={item.names.join(" · ")}
              onPress={() => {
                onClose();
                open(item.page, null);
              }}
            />
          ))}
        </Group>
      )}
      {files !== null && (
        <Group title={RETROSPECTIVE_SHARED_FROM_ROOM}>
          <Row label={files} />
        </Group>
      )}
      {appliedOn.length > 0 && (
        <Group title={RETROSPECTIVE_APPLIED_ON}>
          {appliedOn.map((name) => (
            <Row key={name} label={name} />
          ))}
        </Group>
      )}
      {stillLocal.length > 0 && (
        <Group title={RETROSPECTIVE_STILL_ON_THIS_COMPUTER}>
          {stillLocal.map(({ id, summary }) => (
            <Row key={id} label={summary} />
          ))}
          {status?.principal?.kind !== "team" && (
            <Row
              label={RETROSPECTIVE_MOVE_TO_PERSONAL}
              symbol="arrow.right.arrow.left"
              onPress={() => onNext("move")}
            />
          )}
        </Group>
      )}
      {planes !== null && planesOfferStopSharing(planes) && (
        <Group>
          <Row
            label={RETROSPECTIVE_STOP_SHARING}
            symbol="rectangle.portrait.and.arrow.right"
            onPress={() => onNext("stop")}
          />
        </Group>
      )}
      <Note>{RETROSPECTIVE_DISCLOSURE}</Note>
    </Step>
  );
}
