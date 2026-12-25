import { notificationAsync, NotificationFeedbackType } from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, ScrollView } from "react-native";
import {
  SANDBOX_BATCH_DESTROYING,
  SANDBOX_SESSIONS_CAPTION,
  sandboxBatchEnds,
  sandboxBatchGuardOf,
  sandboxBatchTargetLine,
  sandboxDestroyWordTyped,
  sandboxRestingPreview,
  sandboxTypedNameReason,
  type SandboxBatchTargetLine,
} from "@/components/hosts/sandbox-confirm-model";
import type { SandboxDestroyBatchGuard } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  SANDBOX_DEFAULT_IDLE_MINUTES,
  SANDBOX_DEFAULT_RESTING_MINUTES,
  configurationCopy,
  formatSandboxDate,
  sandboxPeriodDraft,
  sandboxPeriodMinutes,
  sandboxPeriodRefusal,
  sandboxRetentionIsWithdrawn,
  sandboxRowAwake,
  sandboxSessionPills,
  sandboxSessionsLine,
  sandboxVisibleName,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  KEEP_THIS_SANDBOX,
  alreadyDestroyedLine,
  configurationLabel,
  keepPreviewLine,
  keptByLine,
  paidByLine,
  startedByLine,
} from "@/lib/sandboxes/sandbox-strings";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { Field, Group, MainButton, Note, Row } from "../../controls";
import { useSettings } from "../../frame";
import { useCell, usePeek } from "../cell";
import { destroyWarning, wakeOf } from "./confirm";
import { failureReason } from "./failure";
import {
  hostFacts,
  lastReport,
  useHostFacts,
  useMinute,
  usePeeks,
  useSandboxService,
} from "./model";
import { DangerButton, Refusal } from "./parts";
import { PeriodFields } from "./period";
import { DestroySkipped, SignInNeeded } from "./service";

const NAME_MAX_LENGTH = 191;
const MINUTE_MS = 60_000;
/** How many sandboxes one press destroys at a time. */
const DESTROYED_AT_ONCE = 6;
/** How long one read of the list answers for a batch. */
const LIST_GOOD_FOR_MS = 5_000;

/** One write from a sheet, which closes once it has saved. */
function useSheetWrite(name: string) {
  const { back } = useSettings();
  const open = useRef(true);
  const [writing, setWriting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  async function write(send: () => Promise<"saved" | "gone">, failed: string) {
    if (writing) return;
    setWriting(true);
    setProblem(null);
    try {
      const outcome = await send();
      if (!open.current) return;
      if (outcome === "saved") {
        void notificationAsync(NotificationFeedbackType.Success);
        back();
      } else {
        setGone(true);
        setProblem(alreadyDestroyedLine(name));
      }
    } catch (error) {
      if (!open.current) return;
      const reason =
        error instanceof Error ? failureReason(error, null, false) : null;
      setProblem(reason ?? failed);
    } finally {
      if (open.current) setWriting(false);
    }
  }
  return { writing, problem, gone, write, back };
}

export function RenameSheet({ row }: { row: SandboxSummary }) {
  const service = useSandboxService();
  const { writing, problem, gone, write } = useSheetWrite(row.displayName);
  const [name, setName] = useState(row.displayName);
  const typed = name.trim();
  const long = typed.length > NAME_MAX_LENGTH;
  return (
    <>
      <Group
        footer={
          (long || problem !== null) && (
            <Refusal>
              {long
                ? `At most ${NAME_MAX_LENGTH} characters.`
                : (problem ?? "")}
            </Refusal>
          )
        }
      >
        <Field
          label="Name"
          value={name}
          onChange={setName}
          autoFocus
          disabled={writing}
        />
      </Group>
      <MainButton
        label="Save"
        busy={writing}
        disabled={
          gone || long || typed.length === 0 || typed === row.displayName
        }
        onPress={() =>
          void write(
            () =>
              service.patch(row.id, {
                displayName: typed,
                idleMinutes: null,
                destroyAfterRestingMinutes: null,
              }),
            "Couldn't save the sandbox's settings.",
          )
        }
      />
    </>
  );
}

export function IdleSheet({ row }: { row: SandboxSummary }) {
  const service = useSandboxService();
  const now = useMinute();
  const { writing, problem, gone, write } = useSheetWrite(row.displayName);
  const [idle, setIdle] = useState(() =>
    sandboxPeriodDraft(row.idleMinutes ?? SANDBOX_DEFAULT_IDLE_MINUTES),
  );
  const [resting, setResting] = useState(() =>
    sandboxPeriodDraft(row.destroyAfterRestingMinutes),
  );
  const idleMinutes = sandboxPeriodMinutes(idle);
  const restingMinutes = sandboxPeriodMinutes(resting);
  const restingChanged = restingMinutes !== row.destroyAfterRestingMinutes;
  const refused =
    sandboxPeriodRefusal("idle", idle) !== null ||
    sandboxPeriodRefusal("resting", resting) !== null;
  return (
    <>
      <PeriodFields
        kind="idle"
        draft={idle}
        disabled={writing}
        note="Idle means no agent turn in progress, no command at work, no forwarded port in use and no browser tab on screen. A command that prints nothing and hardly computes for 15 minutes no longer counts."
        onChange={setIdle}
      />
      <PeriodFields
        kind="resting"
        draft={resting}
        disabled={writing}
        note={
          restingChanged && !refused && !sandboxRetentionIsWithdrawn(row)
            ? sandboxRestingPreview(restingMinutes, now)
            : null
        }
        onChange={setResting}
      />
      {problem !== null && <Refusal>{problem}</Refusal>}
      <MainButton
        label="Save"
        busy={writing}
        disabled={gone || refused || idleMinutes === null}
        onPress={() =>
          void write(
            () =>
              service.patch(row.id, {
                displayName: null,
                idleMinutes,
                // 0 is never; null leaves the period and its clock alone.
                destroyAfterRestingMinutes: restingChanged
                  ? (restingMinutes ?? 0)
                  : null,
              }),
            "Couldn't save the sandbox's settings.",
          )
        }
      />
    </>
  );
}

export function KeepSheet({
  row,
  credits,
}: {
  row: SandboxSummary;
  credits: SandboxPageConfiguration | null;
}) {
  const service = useSandboxService();
  const now = useMinute();
  const catalogue = useCell(service.catalogue);
  const { writing, problem, gone, write } = useSheetWrite(row.displayName);
  const wake = wakeOf(row, catalogue.data);
  const until = now + SANDBOX_DEFAULT_RESTING_MINUTES * MINUTE_MS;
  return (
    <>
      {!sandboxRetentionIsWithdrawn(row) && (
        <Note>
          {keepPreviewLine(
            SANDBOX_DEFAULT_RESTING_MINUTES / (24 * 60),
            formatSandboxDate(until, true),
          )}
        </Note>
      )}
      <Group
        title="After Keep"
        footer={
          credits === null
            ? null
            : `${configurationLabel(configurationCopy(credits))}'s defaults; change them on the row afterwards.`
        }
      >
        <Row
          label={[startedByLine("an agent"), keptByLine("you")].join(" · ")}
        />
        {credits !== null && (
          <Row
            label={`${paidByLine(credits.kind === "personal" ? "you" : credits.teamName)} while awake.`}
          />
        )}
        <Row
          label={[
            `Suspends after ${SANDBOX_DEFAULT_IDLE_MINUTES} idle min`,
            wake,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        />
      </Group>
      {problem !== null && <Refusal>{problem}</Refusal>}
      <MainButton
        label={KEEP_THIS_SANDBOX}
        busy={writing}
        disabled={gone}
        onPress={() =>
          void write(() => service.keep(row.id), "Couldn't keep the sandbox.")
        }
      />
    </>
  );
}

/** The sandbox's name has to be typed: its disk cannot be brought back. */
export function DestroySheet({
  row,
  name: shown,
}: {
  row: SandboxSummary;
  name: string;
}) {
  const service = useSandboxService();
  const { back } = useSettings();
  const now = useMinute();
  const pod = row.kind === "automation";
  const name = pod ? sandboxVisibleName(shown) : shown;
  const [typed, setTyped] = useState("");
  const { report } = useHostFacts(row, true, now);
  const hosts = usePeek(service.fleet.hosts);
  const registered =
    hosts?.find((host) => host.hostId === row.hostId)?.sandboxState ?? null;
  const reason =
    pod && name.length === 0
      ? ""
      : sandboxTypedNameReason(pod ? sandboxVisibleName(typed) : typed, name);
  const sessions = sandboxSessionPills(report);
  return (
    <>
      <Note>
        {`${destroyWarning(row, report, registered)} The disk is not recoverable; files on it were never synced anywhere. Published conversations stay readable.`}
      </Note>
      {sessions.length > 0 && (
        <Group footer="Known running agents and Task terminals. Other sessions may also be interrupted.">
          {sessions.map((session) => (
            <Row
              key={session.key}
              label={session.label}
              value={session.working ? "Working" : undefined}
            />
          ))}
        </Group>
      )}
      <Group title="Type the name to confirm">
        <Field
          label="Type the name to confirm"
          placeholder={name}
          value={typed}
          onChange={setTyped}
          autoFocus
        />
      </Group>
      <DangerButton
        label="Destroy"
        busy={false}
        disabled={reason !== null}
        onPress={() => {
          back();
          void service.destroy(row);
        }}
      />
    </>
  );
}

type Settled =
  | { readonly kind: "destroyed" | "destroying" }
  | { readonly kind: "skipped" | "failed"; readonly message: string };

const isSent = (outcome: Settled | undefined) =>
  outcome?.kind === "destroyed" || outcome?.kind === "destroying";

/**
 * Several sandboxes in one press, a few at a time, each checked against a list
 * newer than the press. What became of each stays for as long as the sheet.
 */
function useBatchDestroy() {
  const service = useSandboxService();
  const [results, setResults] = useState<ReadonlyMap<string, Settled>>(
    new Map(),
  );
  const [sending, setSending] = useState(false);

  async function send(
    targets: readonly {
      readonly row: SandboxSummary;
      readonly guard: SandboxDestroyBatchGuard;
    }[],
  ): Promise<ReadonlyMap<string, Settled>> {
    setSending(true);
    let shared: {
      readonly at: number;
      readonly list: Promise<readonly SandboxSummary[]>;
    } | null = null;
    const readList = () => {
      if (shared !== null && Date.now() - shared.at < LIST_GOOD_FOR_MS)
        return shared.list;
      const next = { at: Date.now(), list: service.freshList() };
      shared = next;
      next.list.catch(() => {
        if (shared === next) shared = null;
      });
      return next.list;
    };
    const settled = new Map(results);
    const queue = [...targets];
    const work = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { row, guard } = next;
        const error = await service.destroyChecked(row, guard, readList);
        settled.set(
          row.id,
          error === null
            ? {
                kind:
                  service.rowOf(row.id) === null ? "destroyed" : "destroying",
              }
            : {
                kind: error instanceof DestroySkipped ? "skipped" : "failed",
                message: error.message,
              },
        );
        setResults(new Map(settled));
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(DESTROYED_AT_ONCE, targets.length) }, work),
    );
    service.reread();
    setSending(false);
    void notificationAsync(
      [...settled.values()].every(isSent)
        ? NotificationFeedbackType.Success
        : NotificationFeedbackType.Warning,
    );
    return settled;
  }
  return { results, sending, send };
}

function settledLine(outcome: Settled | undefined): string | null {
  if (outcome?.kind === "skipped") return `Skipped · ${outcome.message}`;
  return outcome?.kind === "failed"
    ? `Not destroyed · ${outcome.message}`
    : null;
}

/** Several sandboxes at once, each checked again before it goes. */
export function DestroySelectedSheet({
  opened,
  onDestroyed,
}: {
  opened: readonly SandboxSummary[];
  /** The ones that are gone or going, to drop from the selection. */
  onDestroyed: (ids: readonly string[]) => void;
}) {
  const service = useSandboxService();
  const { back } = useSettings();
  const now = useMinute();
  const listed = useCell(service.fleet.sandboxes);
  const cells = useMemo(
    () => opened.map((row) => service.status.of(row.hostId)),
    [opened, service],
  );
  const hosts = usePeeks(cells);
  const { results, sending, send } = useBatchDestroy();
  const [sent, setSent] = useState<number | null>(null);
  const [typed, setTyped] = useState("");

  // An awake host is asked once more here; a report never wakes one that rests.
  useEffect(() => {
    if (service.account === null) return;
    opened.forEach((row, index) => {
      if (sandboxRowAwake(row)) void cells[index]?.refresh();
    });
  }, [service, opened, cells]);

  const targets = opened.map((row, index) => {
    const current = listed.data?.find((other) => other.id === row.id) ?? null;
    const facts = hostFacts(current ?? row, hosts[index] ?? null, now);
    const outcome = results.get(row.id);
    const guard = sandboxBatchGuardOf(row, current ?? row);
    const line: SandboxBatchTargetLine = isSent(outcome)
      ? current === null
        ? { dot: "resting", text: "Destroyed", ends: 0 }
        : SANDBOX_BATCH_DESTROYING
      : outcome?.kind === "skipped"
        ? { dot: "warning", text: "", ends: 0 }
        : sandboxBatchTargetLine(current, guard, facts.report);
    return { row, current, guard, outcome, line };
  });
  // A sandbox that was skipped, sent, or has left the list is not sent again.
  const pending = targets.filter(
    ({ outcome, current }) =>
      current !== null && (outcome === undefined || outcome.kind === "failed"),
  );
  const tried = sent !== null && !sending;
  const count = sent ?? pending.length;
  const ending = sandboxBatchEnds(pending.map(({ line }) => line.ends));
  const asksWord = ending !== null && sent === null;

  async function destroy() {
    setSent((before) => before ?? pending.length);
    const settled = await send(
      pending.map(({ row, current, guard }) => ({
        row: current ?? row,
        guard,
      })),
    );
    onDestroyed(
      [...settled].flatMap(([id, outcome]) => (isSent(outcome) ? [id] : [])),
    );
    if ([...settled.values()].every(isSent)) back();
  }

  return (
    <>
      <ScrollView style={{ maxHeight: 280 }} alwaysBounceVertical={false}>
        <Group>
          {targets.map(({ row, current, outcome, line }) => (
            <Row
              key={row.id}
              label={current?.displayName ?? row.displayName}
              detail={[line.text, settledLine(outcome)]
                .filter((part) => part !== null && part !== "")
                .join("\n")}
              busy={sending && outcome === undefined}
            />
          ))}
        </Group>
      </ScrollView>
      <Note>
        {`${ending === null ? "" : `This ends ${ending}. `}${count === 1 ? "Its" : "Their"} files are deleted. This can't be undone.`}
      </Note>
      {asksWord && (
        <Group title="Type destroy to confirm">
          <Field
            label="Type destroy to confirm"
            placeholder="destroy"
            value={typed}
            onChange={setTyped}
          />
        </Group>
      )}
      <DangerButton
        label={tried ? "Retry" : `Destroy ${count}`}
        busy={sending}
        disabled={
          pending.length === 0 || (asksWord && !sandboxDestroyWordTyped(typed))
        }
        onPress={() => void destroy()}
      />
    </>
  );
}

/** An offline sandbox offered for removal, with the short id its row shows. */
interface RemovableOffline {
  readonly sandbox: SandboxSummary;
  readonly shortId: string;
}

/** An Automations host is never removed this way. */
const removable = (targets: readonly RemovableOffline[]) =>
  targets.filter(({ sandbox }) => sandbox.kind !== "automation");

export function removeOfflineTitle(
  targets: readonly RemovableOffline[],
): string {
  const { length } = removable(targets);
  return `Remove ${length} offline ${length === 1 ? "sandbox" : "sandboxes"}`;
}

function removedLine(name: string, outcome: Settled): string {
  switch (outcome.kind) {
    case "destroyed":
      return `${name} · destroyed`;
    case "destroying":
      return `${name} · Destroying · pending`;
    case "skipped":
      return `${name} · ${outcome.message}`;
    case "failed":
      return `${name} · couldn't be destroyed: ${outcome.message}`;
  }
}

/**
 * Removes offline sandboxes. One whose host last reported sessions asks for
 * its name first; the targets stay as they were when the sheet opened.
 */
export function RemoveOfflineSheet({
  targets: given,
}: {
  targets: readonly RemovableOffline[];
}) {
  const service = useSandboxService();
  const { back } = useSettings();
  const now = useMinute();
  const [targets] = useState(() => removable(given));
  const hosts = usePeeks(
    useMemo(
      () => targets.map(({ sandbox }) => service.status.of(sandbox.hostId)),
      [targets, service],
    ),
  );
  const { results, sending, send } = useBatchDestroy();
  const [tried, setTried] = useState(false);
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const rows = targets.map(({ sandbox, shortId }, index) => {
    const report = lastReport(hosts[index] ?? null);
    const reason =
      report.kind === "stale" && report.count > 0
        ? sandboxTypedNameReason(typed[sandbox.id] ?? "", sandbox.displayName)
        : null;
    return { sandbox, shortId, report, reason };
  });
  const pending = rows.filter(({ sandbox }) => {
    const outcome = results.get(sandbox.id);
    return outcome === undefined || outcome.kind === "failed";
  });
  const count = targets.length;
  return (
    <>
      <ScrollView style={{ maxHeight: 240 }} alwaysBounceVertical={false}>
        <Group>
          {rows.map(({ sandbox, shortId }) => (
            <Row
              key={sandbox.id}
              label={sandbox.displayName}
              value={shortId}
              busy={sending && results.get(sandbox.id) === undefined}
            />
          ))}
        </Group>
      </ScrollView>
      <Note>
        Files on these sandboxes cannot be recovered; published conversations
        stay readable.
      </Note>
      {rows.map(
        ({ sandbox, report, reason }) =>
          report.kind === "stale" &&
          report.count > 0 && (
            <Group
              key={sandbox.id}
              title={sandbox.displayName}
              footer={
                reason === null || reason === "" ? (
                  SANDBOX_SESSIONS_CAPTION
                ) : (
                  <Refusal>{reason}</Refusal>
                )
              }
            >
              <Row label={sandboxSessionsLine(report, now)} />
              <Field
                label="Type the name to confirm"
                value={typed[sandbox.id] ?? ""}
                disabled={sending}
                onChange={(name) =>
                  setTyped((names) => ({ ...names, [sandbox.id]: name }))
                }
              />
            </Group>
          ),
      )}
      {results.size > 0 && (
        <Note>
          {rows
            .flatMap(({ sandbox }) => {
              const outcome = results.get(sandbox.id);
              return outcome === undefined
                ? []
                : [removedLine(sandbox.displayName, outcome)];
            })
            .join("\n")}
        </Note>
      )}
      {tried && !sending && pending.length === 0 ? (
        <MainButton label="Done" busy={false} disabled={false} onPress={back} />
      ) : (
        <DangerButton
          label={tried && !sending ? "Retry" : `Remove ${count}`}
          busy={sending}
          disabled={
            pending.length === 0 ||
            pending.some(({ reason }) => reason !== null)
          }
          onPress={() => {
            if (service.account === null) {
              Alert.alert(new SignInNeeded().message);
              return;
            }
            setTried(true);
            void send(
              pending.map(({ sandbox }) => ({
                row: sandbox,
                guard: "offline",
              })),
            );
          }}
        />
      )}
    </>
  );
}
