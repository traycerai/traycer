import { useCallback, useEffect, useMemo, useState } from "react";
import { HOW_TRAYCER_HANDLES_THIS } from "@/components/settings/members/copy";
import { dataHandlingNoticeText } from "@/components/settings/members/data-handling-notice-text";
import { needsUpdateSubtitle } from "@/components/settings/environment/environment-picker-model";
import {
  GUIDE_DIFFERS_NOTE,
  MOVE_DISCLOSURE,
  MOVE_DISCLOSURE_VERSION,
  MOVE_SECTIONS,
  MOVE_SHEET_DESCRIPTION,
  PLAN_CHANGED_TEXT,
  STAYS_MCP_SERVERS_TITLE,
  moveItemChoiceKey,
  moveKeyChoices,
  moveRecipientSentence,
  moveRowChoices,
  movesSectionRows,
  movesSummary,
  notAwaitingLine,
  nothingToMoveLine,
  planMovesASecret,
  planMovesNothing,
  rowsLeftHere,
  staysRowsByName,
  type MoveChoices,
  type MovePlan,
  type MoveRow,
} from "@/components/settings/move-sheet-model";
import { moveRowLabel } from "@/components/settings/personal/personal-page-status";
import {
  MOVE_NEEDS_CONNECTION,
  stageNeedsConnection,
} from "@/lib/environment/computer-needs-connection";
import { ownExecutablesToSave } from "@/lib/environment/move-own-executables";
import {
  isMoveNotAwaiting,
  runEnvironmentMove,
} from "@traycer-clients/shared/environment/environment-move-flow";
import { readPersonalForMove } from "@traycer-clients/shared/environment/personal-for-move";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { AccountReads } from "../../accountReads";
import { Group, Note, Row, rpc, type Remote } from "../../controls";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { sayFailed } from "../hosts/failed";
import type { HostState } from "../hosts/state";
import { useFleet, usePersonal, useScopeHosts } from "../inventory";
import { refreshAfterMove } from "./moves";
import {
  Failed,
  Hero,
  Loading,
  Notice,
  SmallButton,
  Step,
  useAsked,
  useKeptRemote,
} from "./parts";
import {
  MOVE_START_FAILED,
  PERSONAL_UNREAD_LINE,
  movedOnReading,
  saveOwnExecutables,
} from "./reference/legacy";
import type { MoveTarget } from "./reference/progress";

const LEAVE_HERE = "Leave on this computer only";

function rowKey(row: MoveRow): string {
  return `${row.kind}:${row.key}:${row.os ?? ""}`;
}

/** What the move does, read from the computer against today's Personal. */
async function readLegacyPlan(
  remote: Remote,
  account: AccountReads,
  personalId: string | null,
) {
  const personal = await readPersonalForMove(account.cloud);
  const environmentId = personalId ?? personal?.environmentId ?? null;
  if (environmentId === null) return { kind: "unnamed" } as const;
  const comparison = personal?.comparison ?? { personal: null };
  try {
    const plan = await rpc(remote, "environment.move.plan", {
      target: { kind: "personal", environmentId },
      ...comparison,
      savesExecutables: true,
    });
    return { kind: "plan", plan, environmentId, comparison } as const;
  } catch (error) {
    if (!isMoveNotAwaiting(error)) throw error;
    return { kind: "moved_on" } as const;
  }
}

/** The move into Personal on a computer from before one plan moved anything. */
export function LegacyMove({
  host,
  account,
  onStarted,
  onClose,
}: {
  host: HostState;
  account: AccountReads;
  onStarted: (target: MoveTarget) => void;
  onClose: () => void;
}) {
  const { hostId, name } = host;
  const settings = useSettings();
  const fleet = useFleet();
  const remote = useKeptRemote(host.remote);
  const personal = usePersonal(useScopeHosts().hosts);
  const listed = useCell(fleet.environments).data !== null;
  const served = host.supports("environment.move.plan");
  const { environmentId: personalId } = personal;
  // A person with no Personal yet has nobody running it.
  const reach = listed && personalId === null ? "ready" : personal.state;
  const read = useAsked(
    useMemo(
      () =>
        remote !== null && served && listed
          ? () => readLegacyPlan(remote, account, personalId)
          : null,
      [remote, served, listed, account, personalId],
    ),
  );
  const [choices, setChoices] = useState<MoveChoices>(() => new Map());
  const [open, setOpen] = useState(false);
  const [changed, setChanged] = useState(false);
  const [sending, setSending] = useState(false);
  const [notAwaiting, setNotAwaiting] = useState(false);
  const started = useMemo(
    (): MoveTarget => ({
      hostId,
      hostName: name,
      destinationKind: "personal",
      destinationLabel: "Personal",
      targetEnvironmentId: personalId,
      commit: null,
      movedCount: null,
    }),
    [hostId, name, personalId],
  );
  const underWay = useCallback(() => onStarted(started), [onStarted, started]);
  const answer = read.loading ? null : read.data;
  const movedOn = notAwaiting || answer?.kind === "moved_on";
  const plan = answer?.kind === "plan" && !movedOn ? answer : null;
  const shown = reach === "ready" ? (plan?.plan ?? null) : null;
  const outdated =
    !served ||
    (shown !== null && shown.disclosureVersion !== MOVE_DISCLOSURE_VERSION);

  const retry = () => {
    setNotAwaiting(false);
    void read.refetch();
  };
  const send = async (held: NonNullable<typeof plan>, target: Remote) => {
    setSending(true);
    setChanged(false);
    try {
      const result = await runEnvironmentMove(
        {
          stage: (request) => rpc(target, "environment.move.stage", request),
          start: (request) => rpc(target, "environment.move.start", request),
        },
        account.cloud,
        {
          hostId,
          target: { kind: "personal", environmentId: held.environmentId },
          planHash: held.plan.planHash,
          keyChoices: moveKeyChoices(held.plan, choices),
          ...held.comparison,
          savesExecutables: true,
        },
        (staged) =>
          saveOwnExecutables(target, account.cloud, held.environmentId, {
            rows: ownExecutablesToSave(held.plan.rows.moves),
            executables:
              "executables" in staged ? (staged.executables ?? []) : [],
            handOver() {
              if (settings.remote !== null)
                rpc(settings.remote, "environment.readNow", {
                  environmentId: held.environmentId,
                }).catch(() => undefined);
            },
          }),
      );
      void refreshAfterMove(fleet, hostId);
      switch (result.kind) {
        case "started":
          onStarted(started);
          return;
        case "plan_changed":
        case "refused":
          setChanged(true);
          setChoices(new Map());
          await read.refetch();
          return;
        case "not_awaiting":
          setNotAwaiting(true);
          return;
        case "sign_in_changed":
          return;
      }
    } catch (error) {
      sayFailed(
        error,
        error instanceof HostRpcError && stageNeedsConnection(error)
          ? MOVE_NEEDS_CONNECTION
          : MOVE_START_FAILED,
      );
    } finally {
      setSending(false);
    }
  };
  const choose = (row: MoveRow, stays: boolean) => {
    const next = new Map(choices);
    if (stays) next.set(moveItemChoiceKey(row), "stays");
    else next.delete(moveItemChoiceKey(row));
    setChoices(next);
  };
  return (
    <Step
      title=""
      leave={{ label: "Not now", onPress: onClose }}
      locked={false}
      main={
        outdated
          ? null
          : {
              label: "Move to Personal",
              busy: sending,
              disabled: shown === null || host.remote === null,
              onPress: () => {
                if (plan !== null && remote !== null) void send(plan, remote);
              },
            }
      }
      problem={null}
    >
      <Hero
        symbol="cloud"
        title={`Move ${name} to Personal?`}
        detail={MOVE_SHEET_DESCRIPTION}
      />
      {outdated && <Note>{needsUpdateSubtitle(name)}</Note>}
      {changed && <Notice tone="warning">{PLAN_CHANGED_TEXT}</Notice>}
      {read.error !== null && (
        <Failed
          message={
            read.error instanceof Error ? read.error.message : MOVE_START_FAILED
          }
          action="Retry"
          busy={read.loading}
          onRetry={retry}
        />
      )}
      {(reach === "failed" || answer?.kind === "unnamed") && (
        <Failed
          message={PERSONAL_UNREAD_LINE}
          action="Retry"
          busy={read.loading}
          onRetry={() => {
            void fleet.environments.refresh();
            if (personalId !== null)
              void fleet.summaries.of(personalId).refresh();
            retry();
          }}
        />
      )}
      {movedOn && remote !== null ? (
        <MovedOn
          remote={remote}
          name={name}
          onUnderWay={underWay}
          onNotThisMove={onClose}
          onRetry={retry}
        />
      ) : (
        served &&
        reach !== "failed" &&
        read.error === null &&
        (answer === null || reach === "loading") && (
          <Loading label="Reading what this move changes…" />
        )
      )}
      {shown !== null && (
        <PlanGroups
          plan={shown}
          hostName={name}
          choices={choices}
          reached={personal.running
            .filter((row) => row.hostId !== hostId)
            .map((row) => row.name)}
          open={open}
          onOpen={() => setOpen(!open)}
          onChoose={choose}
        />
      )}
    </Step>
  );
}

/** The computer has no move waiting; its status says what it did instead. */
function MovedOn({
  remote,
  name,
  onUnderWay,
  onNotThisMove,
  onRetry,
}: {
  remote: Remote;
  name: string;
  onUnderWay: () => void;
  onNotThisMove: () => void;
  onRetry: () => void;
}) {
  const { data, error } = useAsked(
    useMemo(() => () => rpc(remote, "environment.status", {}), [remote]),
  );
  const reading = data === null ? null : movedOnReading(data);
  useEffect(() => {
    if (reading === "this_move") onUnderWay();
    else if (reading === "not_this_move") onNotThisMove();
  }, [reading, onUnderWay, onNotThisMove]);
  if (error === null && reading !== "nothing")
    return <Loading label="Reading what this move changes…" />;
  return (
    <Failed
      message={error === null ? notAwaitingLine(name) : MOVE_START_FAILED}
      action="Retry"
      busy={false}
      onRetry={onRetry}
    />
  );
}

function PlanGroups({
  plan,
  hostName,
  choices,
  reached,
  open,
  onOpen,
  onChoose,
}: {
  plan: MovePlan;
  hostName: string;
  choices: MoveChoices;
  /** The other computers that already run Personal. */
  reached: readonly string[];
  open: boolean;
  onOpen: () => void;
  onChoose: (row: MoveRow, stays: boolean) => void;
}) {
  const nothing = planMovesNothing(plan);
  const moving = movesSectionRows(plan, choices);
  return (
    <>
      {(nothing || moving.length > 0) && (
        <Group title="Moves to Personal">
          <Row
            label={nothing ? nothingToMoveLine(hostName) : movesSummary(moving)}
          />
        </Group>
      )}
      <Group>
        <Row
          label="Details"
          symbol={open ? "chevron.down" : "chevron.right"}
          chevron={false}
          onPress={onOpen}
        />
      </Group>
      {open && (
        <PlanDetails
          plan={plan}
          choices={choices}
          reached={reached}
          onChoose={onChoose}
        />
      )}
    </>
  );
}

function PlanDetails({
  plan,
  choices,
  reached,
  onChoose,
}: {
  plan: MovePlan;
  choices: MoveChoices;
  reached: readonly string[];
  onChoose: (row: MoveRow, stays: boolean) => void;
}) {
  const nothing = planMovesNothing(plan);
  const moving = movesSectionRows(plan, choices);
  const left = rowsLeftHere(plan, choices);
  return (
    <>
      {moving.length > 0 && (
        <Group title={`Moves to Personal ${String(moving.length)}`}>
          {moving.map(({ row }) => (
            <Row
              key={rowKey(row)}
              label={moveRowLabel(row)}
              detail={row.detail}
            >
              {moveRowChoices(row).stays && (
                <SmallButton
                  label={LEAVE_HERE}
                  hint={moveRowLabel(row)}
                  disabled={false}
                  onPress={() => onChoose(row, true)}
                />
              )}
            </Row>
          ))}
        </Group>
      )}
      {MOVE_SECTIONS.map((section) => {
        const stays = section.rows === "staysOnThisComputer";
        const rows = plan.rows[section.rows];
        const chosen = stays ? left : [];
        const count = rows.length + chosen.length;
        if (count === 0 && (section.empty === null || nothing)) return null;
        const { mcpServerNames, others } = stays
          ? staysRowsByName(rows)
          : { mcpServerNames: [], others: rows };
        return (
          <Group key={section.rows} title={`${section.title} ${String(count)}`}>
            {count === 0 && <Row label={section.empty ?? ""} />}
            {mcpServerNames.length > 0 && (
              <Row
                label={STAYS_MCP_SERVERS_TITLE}
                detail={mcpServerNames.join(", ")}
              />
            )}
            {others.map((row) =>
              section.detailSeparator === null ? (
                <Row
                  key={rowKey(row)}
                  label={row.detail ?? moveRowLabel(row)}
                />
              ) : (
                <Row
                  key={rowKey(row)}
                  label={moveRowLabel(row)}
                  detail={row.detail}
                />
              ),
            )}
            {chosen.map((row) => (
              <Row
                key={`chosen:${rowKey(row)}`}
                label={moveRowLabel(row)}
                detail={LEAVE_HERE}
              >
                <SmallButton
                  label="Undo"
                  hint={moveRowLabel(row)}
                  disabled={false}
                  onPress={() => onChoose(row, false)}
                />
              </Row>
            ))}
          </Group>
        );
      })}
      {plan.guideDiffers && <Note>{GUIDE_DIFFERS_NOTE}</Note>}
      {!nothing && (
        <>
          {planMovesASecret(plan, choices) && (
            <Note>{`${MOVE_DISCLOSURE} ${moveRecipientSentence(reached)}`}</Note>
          )}
          <Handling />
        </>
      )}
    </>
  );
}

function Handling() {
  const [open, setOpen] = useState(false);
  return (
    <Group footer={open && dataHandlingNoticeText()}>
      <Row
        label={HOW_TRAYCER_HANDLES_THIS}
        symbol={open ? "chevron.down" : "chevron.right"}
        chevron={false}
        onPress={() => setOpen(!open)}
      />
    </Group>
  );
}
