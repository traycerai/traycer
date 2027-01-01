import {
  useCallback,
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { isSandboxTerminalState } from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { threadListedUnderBot } from "@/components/task-bots/chat-authority";
import {
  useChatMove,
  type ChatMoveResult,
} from "@/hooks/chats/use-chat-continue-here";
import { hostAnswersNow } from "@/hooks/chats/use-chat-move-destinations";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  rowsAnswerForIds,
} from "@traycer/protocol/host/epic/chat-records";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  type NumberedChatStay,
  observeNumberedChatRecord,
  getChatLiveMove,
  readNumberedChatMove,
  useChatLiveMove,
} from "@/lib/chats/chat-live-move-state";
import { hasConflictingChatPublicIds } from "@/stores/epics/canvas/types";
import type {
  ChatRecordRefRow,
  ChatRecordRefs,
} from "@/stores/epics/open-epic/chat-record-refs";
import { isConcreteChatHostId } from "@/lib/chats/chat-tab-ownership";
import { readCachedCloudChatsForTask } from "@/lib/chats/cloud-chat-list-cache";
import { statedCloudChatPublicId } from "@/lib/chats/held-chat-public-id";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { displayTitle } from "@/lib/display-title";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { ChatOfferSource } from "./use-chat-clone-offer";
import { MoveDialog, MovePreview, type MoveDialogProps } from "./move-dialog";
import { ChatMoveFolders } from "./move-folder-pairs";
import {
  THREAD_MOVE_NOTICE,
  chatTypeUnconfirmed,
} from "./move-thread-messages";
import {
  MoveProgress,
  ThreadPicker,
  SeparationWarning,
  type MoveProgressRow,
  type ThreadChoice,
} from "./move-threads";
import { useMoveWorkspace, type MoveWorkspace } from "./use-move-workspace";

interface Job extends MoveProgressRow {
  source: string;
  sourceName: string | undefined;
  owner: string | null;
  intent: MoveWorkspace["intent"];
  attempt: number;
  operationId?: string | undefined;
  acceptedEpoch?: number | undefined;
}
interface Batch {
  target: HostScopeOption;
  jobs: Job[];
  skipped: { id: string; note: string }[];
}
function titleOf(row: ChatProjection) {
  return displayTitle(
    (!row.isTitleEditedByUser && row.external?.title.trim()) || row.title,
    "thread",
  );
}
function serviceOf(row: ChatProjection) {
  if (row.external) return connectorProviderLabel(row.external.provider);
  return row.externalThread ? "chat service" : null;
}
function unavailable(row: ChatProjection) {
  if (!row.chatKind) return "Chat type unknown";
  if (!row.hostId) return "Computer unknown";
  if (!row.ownedByViewer) return "Not yours to move";
  if (row.pendingMove) return "Move in progress";
  if (row.firstMessageAt === null) return "Nothing saved yet";
  return null;
}

export function BotMoveDialog(
  props: MoveDialogProps & {
    botSource: ChatOfferSource;
    botName: string;
    allowFolders: boolean;
    onBatchStart: () => void;
  },
) {
  const { botSource, botName, target, workspace } = props;
  const { epicId, chatId } = botSource;
  const chats = useMaybeEpicStore((s) => s.chats, null);
  const currentBot = chats?.byId[chatId];
  const [initial, setInitial] = useState<ChatProjection[] | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [picks, setPicks] = useState(new Set<string>());
  const { working } = useEpicAgentActivity(epicId);
  const hosts = useHostOptions().hosts;
  const members = useMemo(
    () =>
      !chats || !currentBot
        ? []
        : chats.allIds
            .map((id) => chats.byId[id])
            .filter(
              ({ chatKind, threadOf, hostId, userId }) =>
                (chatKind === "thread" || chatKind === undefined) &&
                threadListedUnderBot({ threadOf, hostId, userId }, currentBot),
            ),
    [chats, currentBot],
  );
  if (!initial && members.length > 0) setInitial(members);
  const sourceIds = useMemo(
    () => [...new Set(members.flatMap((r) => (r.hostId ? [r.hostId] : [])))],
    [members],
  );
  const gives = useHostNegotiatedMethodVersions(sourceIds, "chat.give");
  const drafts = useRef(new Map<string, MoveWorkspace>());
  const [blocked, setBlocked] = useState(new Set<string>());
  const register = useCallback((id: string, value: MoveWorkspace) => {
    drafts.current.set(id, value);
    setBlocked((old) => {
      if (old.has(id) === value.blocked) return old;
      const next = new Set(old);
      if (value.blocked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  if (!initial) return <MoveDialog {...props} />;
  const originalIds = new Set(initial.map((row) => row.id));
  const additions = members.filter((r) => !originalIds.has(r.id));
  const changes = additions.map((r) => (
    <p key={r.id} className="text-ui-sm wrap-anywhere">
      {titleOf(r)} was added. It won’t move.
      {!batch && target && r.hostId !== target.hostId ? (
        <SeparationWarning service={serviceOf(r)} />
      ) : null}
    </p>
  ));
  if (batch)
    return (
      <RunBatch
        batch={batch}
        setBatch={setBatch}
        source={botSource}
        close={props.onClose}
        changes={changes}
      />
    );
  const currentById = new Map(members.map((row) => [row.id, row]));
  const choices = initial.map((saved): ThreadChoice => {
    const row = currentById.get(saved.id);
    const host = hosts.find((h) => h.hostId === row?.hostId);
    const item = row ?? saved;
    let reason = null;
    if (!row || row.userId !== saved.userId)
      reason = "Thread no longer available";
    else if (row.hostId !== saved.hostId) reason = "Moved elsewhere";
    else if (host && hostAnswersNow(host) && gives.get(host.hostId) === false)
      reason = "Update Traycer there";
    else reason = unavailable(row);

    return {
      id: item.id,
      title: titleOf(item),
      hostId: item.hostId,
      computer: host?.name ?? "Unknown computer",
      working: working.has(item.id),
      archived: item.archivedAt !== null,
      service: row ? serviceOf(row) : null,
      reason,
    };
  });
  const selected = choices.filter(
    (c) =>
      picks.has(c.id) && !c.reason && (!target || c.hostId !== target.hostId),
  );
  const count = selected.length;
  function start() {
    if (!target || !currentBot) return;
    const jobs: Job[] = [
      {
        id: chatId,
        title: botName,
        source: botSource.sourceHostId,
        sourceName: props.source?.name,
        owner: currentBot.userId,
        intent: workspace?.intent,
        status: "moving",
        attempt: 0,
      },
    ];
    for (const row of selected) {
      const draft = drafts.current.get(row.id);
      if (!row.hostId || (props.allowFolders && !draft) || draft?.blocked)
        return;
      jobs.push({
        id: row.id,
        title: row.title,
        source: row.hostId,
        sourceName: hosts.find((host) => host.hostId === row.hostId)?.name,
        owner: chats.byId[row.id].userId,
        intent: draft?.intent,
        status: "queued",
        attempt: 0,
      });
    }
    props.onBatchStart();
    const skipped = choices
      .filter((row) => picks.has(row.id) && !selected.includes(row))
      .map((row) => ({
        id: row.id,
        note: row.title + " — " + (row.reason ?? "Already there"),
      }));
    setBatch({ target, jobs, skipped });
  }
  let description = props.description;
  if (props.move && target) {
    description = THREAD_MOVE_NOTICE;
    if (!hostAnswersNow(target))
      description = `The move starts once ${target.name} is awake. ${description}`;
  }
  return (
    <MoveDialog
      {...props}
      description={description}
      moveLabel={
        count === 0
          ? "Move bot only"
          : `Move bot and ${count} thread${count === 1 ? "" : "s"}`
      }
      move={
        props.move && !selected.some((c) => blocked.has(c.id)) ? start : null
      }
      renderPreview={(boundary) => (
        <ThreadPicker
          rows={choices}
          targetId={target?.hostId ?? null}
          selected={new Set(selected.map((row) => row.id))}
          toggle={(id) =>
            setPicks((old) => {
              const next = new Set(old);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
        >
          {changes}
          {target && workspace && props.allowFolders ? (
            <>
              <div className="mt-2 font-medium">Folders on {target.name}</div>
              <div className="min-w-0 divide-y rounded-lg border">
                <Folders
                  title={botName}
                  sourceName={props.source?.name}
                  target={target}
                  workspace={workspace}
                  boundary={boundary}
                />
                {selected.map((row) => (
                  <ThreadFolders
                    key={row.id}
                    epicId={epicId}
                    row={row}
                    source={hosts.find((h) => h.hostId === row.hostId)}
                    target={target}
                    boundary={boundary}
                    register={register}
                  />
                ))}
              </div>
            </>
          ) : null}
        </ThreadPicker>
      )}
    />
  );
}
interface FolderProps {
  target: HostScopeOption;
  boundary: HTMLElement | null;
}
function Folders({
  workspace,
  title,
  sourceName,
  target,
  boundary,
}: FolderProps & {
  workspace: MoveWorkspace;
  title: string;
  sourceName: string | undefined;
}) {
  return workspace.pairs ? (
    <ChatMoveFolders
      name={title}
      sourceName={sourceName}
      target={target}
      workspace={workspace}
      boundary={boundary}
    />
  ) : (
    <div className="grid min-w-0 items-center gap-2 px-3 py-2 wrap-anywhere @min-[34rem]:grid-cols-[36%_1fr]">
      <span>{title}</span>
      {workspace.retry || workspace.checking || workspace.needsUpdate ? (
        <MovePreview
          workspace={workspace}
          target={target}
          boundary={boundary}
          busy={false}
        />
      ) : (
        <span className="text-muted-foreground">Folders unavailable</span>
      )}
    </div>
  );
}
function ThreadFolders({
  row,
  source,
  epicId,
  register,
  ...props
}: FolderProps & {
  row: ThreadChoice;
  source: HostScopeOption | undefined;
  epicId: string;
  register: (id: string, w: MoveWorkspace) => void;
}) {
  const workspace = useMoveWorkspace({
    epicId,
    chatId: row.id,
    sourceHostId: row.hostId ?? "",
    online:
      !!source &&
      hostAnswersNow(source) &&
      !isSandboxTerminalState(source.sandbox?.state ?? null),
    targetHostId: props.target.hostId,
    unavailable: !hostAnswersNow(props.target),
  });
  useLayoutEffect(
    () => register(row.id, workspace),
    [register, row.id, workspace],
  );
  return (
    <Folders
      {...props}
      sourceName={row.computer}
      title={row.title}
      workspace={workspace}
    />
  );
}

function withResult(job: Job, result: ChatMoveResult): Job {
  const updated = {
    ...job,
    status: result.kind,
    reason: "reason" in result ? result.reason : undefined,
  };
  // Failure to recheck (for example, a failed wake) says nothing about the
  // original handoff. Keep it and block the next send.
  if (job.operationId && result.kind === "failed")
    return { ...updated, status: "unconfirmed" };
  if (result.kind === "unconfirmed")
    return { ...updated, operationId: result.operationId ?? job.operationId };
  if (result.kind === "checking")
    return {
      ...updated,
      operationId: result.operationId,
      acceptedEpoch: result.ownerEpoch,
    };
  return { ...updated, operationId: undefined, acceptedEpoch: undefined };
}

interface RunProps {
  batch: Batch;
  setBatch: React.Dispatch<React.SetStateAction<Batch | null>>;
  source: ChatOfferSource;
  close: () => void;
  changes: React.ReactNode;
}
function RunBatch({ batch, setBatch, source, close, changes }: RunProps) {
  const { jobs, target } = batch;

  const handle = useMaybeOpenEpicHandle();
  const queryClient = useQueryClient();
  const locate = useCallback(
    (job: Job, retry: RetryRead) => {
      const state = handle?.store.getState();
      const cloud = readCachedCloudChatsForTask(
        queryClient,
        source.epicId,
        handle ? getEpicSessionHandleHostId(handle) : null,
      );
      return moveDecision(job, source, {
        row: state?.chats.byId[job.id],
        records: state?.chatRecordRefs.byKey,
        cloud,
        target: target.hostId,
        retry,
      });
    },
    [source, handle, queryClient, target.hostId],
  );

  // Recheck earlier successes after every wait, including the last reply.
  const reconcile = useCallback(
    (rows: Job[]) =>
      rows.map((row) => {
        if (row.status !== "moved") return row;
        const decision = locate(row, undefined);
        return decision.kind === "moved"
          ? row
          : {
              ...row,
              status: "unconfirmed" as const,
              reason:
                "reason" in decision
                  ? decision.reason
                  : "Couldn’t confirm the move.",
            };
      }),
    [locate],
  );

  const finish = useCallback(
    (job: Job, result: ChatMoveResult) => {
      const updated = reconcile(
        jobs.map((row) => (row === job ? withResult(job, result) : row)),
      );
      const next = updated.findIndex((row) => row.status === "queued");
      if (
        next >= 0 &&
        updated[0].status === "moved" &&
        !updated.some(holdsQueue)
      )
        updated[next] = { ...updated[next], status: "moving" };
      setBatch((previous) =>
        previous === batch ? { ...previous, jobs: updated } : previous,
      );
    },
    [jobs, batch, reconcile, setBatch],
  );

  function beforeSend(job: Job, retry: RetryRead) {
    const result = locate(job, retry);
    if (result.kind !== "send") return result;
    const updated = reconcile(jobs);
    if (
      updated.some((row) => row.status === "unconfirmed") ||
      (job !== jobs[0] && updated[0].status !== "moved")
    ) {
      setBatch((previous) =>
        previous === batch
          ? {
              ...previous,
              jobs: updated.map((row) =>
                row === job ? { ...row, status: "queued" as const } : row,
              ),
            }
          : previous,
      );
      return null;
    }
    return result;
  }
  function retry(id: string) {
    setBatch((prev) => {
      if (
        !prev ||
        prev.jobs.some(
          (row) => row.status === "moving" || row.status === "checking",
        )
      )
        return prev;
      return {
        ...prev,
        jobs: prev.jobs.map((job) =>
          job.id === id
            ? {
                ...job,
                attempt: job.attempt + 1,
                status: "moving",
                reason: undefined,
              }
            : job,
        ),
      };
    });
  }
  return (
    <>
      <MoveProgress
        rows={jobs}
        target={target.name}
        changes={
          <>
            {changes}
            {batch.skipped.map(({ id, note }) => (
              <p key={id} className="wrap-anywhere">
                {note}
              </p>
            ))}
          </>
        }
        retry={retry}
        close={close}
      />
      {jobs.map((job) =>
        job.status === "moving" || job.status === "checking" ? (
          <RunMove
            key={JSON.stringify([job.id, job.attempt])}
            job={job}
            source={source}
            target={target}
            locate={locate}
            beforeSend={beforeSend}
            finish={finish}
          />
        ) : null,
      )}
    </>
  );
}
function RunMove({
  job,
  source,
  target,
  locate,
  beforeSend,
  finish,
}: {
  job: Job;
  source: ChatOfferSource;
  target: HostScopeOption;
  locate: (job: Job, retry: RetryRead) => Decision;
  beforeSend: (job: Job, retry: RetryRead) => Decision | null;
  finish: (job: Job, result: ChatMoveResult) => void;
}) {
  const { epicId } = source;
  const bot = job.id === source.chatId;
  const readPlacement = useChatPlacementOnRetry(source, job, target.hostId);
  const sourceHost = useHostOptions().hosts.find(
    (host) => host.hostId === job.source,
  );
  const sourceOnline = useRef(false);
  useLayoutEffect(() => {
    sourceOnline.current = !!sourceHost && hostAnswersNow(sourceHost);
  }, [sourceHost]);
  const records = useMaybeEpicStore((s) => s.chatRecordRefs, null);
  const live = useChatLiveMove(epicId, job.id);
  const started = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { move } = useChatMove({
    epicId,
    chatId: job.id,
    sourceHostId: job.source,
    name: job.title,
    target,
    worktreeIntent: job.intent,
    publicId: bot ? source.publicId : null,
    sourceTileInstanceId: bot ? source.sourceTileInstanceId : undefined,
    refusalMessage: (reason) =>
      reason === "held-by-source"
        ? chatTypeUnconfirmed(job.sourceName)
        : `${target.name} can’t take this chat.`,
    onClose: () => {},
    onResult: (result) => finish(job, result),
    beforeSend: (send) => {
      const check = (retry: RetryRead) => {
        if (!mounted.current) return;
        const result = beforeSend(job, retry);
        if (!result || result.kind === "wait") return;
        if (result.kind !== "send") finish(job, result);
        else if (
          sourceOnline.current &&
          readNegotiatedMethodVersion(job.source, "chat.give") === false
        )
          finish(job, {
            kind: "failed",
            reason: `Update Traycer on ${job.sourceName ?? "the original computer"}.`,
          });
        else send(result.stay);
      };
      if (job.attempt === 0) check(undefined);
      else void readPlacement().then(check, () => check(null));
    },
  });
  useEffect(() => {
    if (job.status === "checking") {
      const result = locate(job, undefined);
      if (result.kind !== "wait" && result.kind !== "send") finish(job, result);
      return;
    }
    if (started.current) return;
    started.current = true;
    move();
  }, [locate, finish, job, live, move, records]);
  return null;
}

// Read the receiving computer’s current record, before the tab resolver can
// substitute a pending destination or the task’s previous projection.
function useChatPlacementOnRetry(
  source: ChatOfferSource,
  job: Job,
  targetId: string,
) {
  const client = useHostClientForHostId(targetId);
  const viewer = useCloudChatViewerId();
  const attempt = useId();
  const version = readHostMethodSchemaVersion(targetId, "epic.listChatRecords");
  const ids = [job.id];
  const query = useHostQuery({
    client: job.attempt && viewer ? client : null,
    method: "epic.listChatRecords",
    params: {
      epicId: source.epicId,
      hasDocReplica: false,
      knownRevision: null,
      ...(version && version.minor >= CHAT_RECORD_SELECT_LIST_MINOR
        ? { select: { kind: "ids" as const, ids } }
        : {}),
    },
    cacheKeyIdentity: [viewer, attempt],
    options: { enabled: false, retry: false, poll: false, gcTime: 0 },
  });
  return async () => {
    if (!client || !viewer) return null;
    const result = await query.refetch();
    if (!result.isSuccess || result.fetchStatus !== "idle") return null;
    const answer = result.data;
    const rows =
      answer.kind === "snapshot"
        ? answer.chats
        : rowsAnswerForIds(ids, answer)?.chats;
    const matches = rows?.filter(
      (r) => r.chatId === job.id && r.ownerUserId === job.owner,
    );
    if (matches?.length !== 1) return null;
    const [record] = matches;
    if (record.firstMessageAt === null) return null;
    if (
      job.id === source.chatId
        ? record.chatKind !== "bot"
        : record.chatKind !== "thread" || record.threadOf !== source.chatId
    )
      return null;
    return numberedStay(
      record,
      record.originHostId,
      job.id === source.chatId ? source.publicId : null,
      job.acceptedEpoch ?? 0,
    );
  };
}

function numberedStay(
  record: Pick<
    ChatRecordRefRow,
    "ownerEpoch" | "ownerUserId" | "pendingMove" | "publicId"
  >,
  ownerHostId: string | null,
  publicId: string | null | undefined,
  minimumEpoch: number,
): NumberedChatStay | null {
  if (
    record.pendingMove ||
    typeof record.ownerEpoch !== "number" ||
    record.ownerEpoch < minimumEpoch ||
    !isConcreteChatHostId(ownerHostId) ||
    hasConflictingChatPublicIds(publicId, record.publicId)
  )
    return null;
  return {
    ownerHostId,
    ownerEpoch: record.ownerEpoch,
    ownerUserId: record.ownerUserId,
  };
}

function taskStays(
  job: Job,
  source: ChatOfferSource,
  records: ChatRecordRefs["byKey"] | undefined,
) {
  const candidates: NumberedChatStay[] = [];
  const publicId = job.id === source.chatId ? source.publicId : null;
  for (const ref of Object.values(records ?? {})) {
    if (ref.chatId !== job.id || ref.ownerUserId !== job.owner) continue;
    const stay = numberedStay(ref, ref.hostId, publicId, 0);
    if (stay) candidates.push(stay);
  }
  return candidates;
}

type Placement = NumberedChatStay | "conflict" | null;

// A tab staying put says nothing about whether another computer took this
// chat. Compare numbered stays at the point of use, after any wake or read.
function currentPlacement(
  job: Job,
  source: ChatOfferSource,
  records: ChatRecordRefs["byKey"] | undefined,
  retry: NumberedChatStay | undefined,
): Placement {
  const { epicId } = source;
  let newest = readNumberedChatMove(epicId, job.id)?.confirmed ?? null;
  if (newest && newest.ownerUserId !== job.owner) return "conflict";
  const candidates = taskStays(job, source, records);
  if (retry) candidates.push(retry);
  let conflict = false;
  for (const stay of candidates) {
    if (!newest || stay.ownerEpoch > newest.ownerEpoch) {
      newest = stay;
      conflict = false;
    } else if (
      stay.ownerEpoch === newest.ownerEpoch &&
      stay.ownerHostId !== newest.ownerHostId
    ) {
      conflict = true;
    }
  }
  if (conflict) return "conflict";
  if (!newest) return null;
  observeNumberedChatRecord(epicId, job.id, newest);
  if (retry && retry.ownerEpoch < newest.ownerEpoch) return "conflict";
  return newest;
}

type RetryRead = NumberedChatStay | null | undefined;
type Decision =
  | ChatMoveResult
  | { kind: "send"; stay: NumberedChatStay | null }
  | { kind: "wait" };
interface Evidence {
  row: ChatProjection | undefined;
  cloud: readonly CloudChatSummary[] | undefined;
  records: ChatRecordRefs["byKey"] | undefined;
  target: string;
  retry: RetryRead;
}
const unconfirmed = {
  kind: "unconfirmed",
  reason: "Couldn’t check where this chat is. Try again.",
} as const;

function moveDecision(
  job: Job,
  source: ChatOfferSource,
  evidence: Evidence,
): Decision {
  const { row, retry, records } = evidence;
  if (!row || !sameChat(job, source, row))
    return {
      kind: "failed",
      reason:
        job.id === source.chatId
          ? "Bot no longer available."
          : "This is no longer a thread of this bot.",
    };
  if (row.pendingMove || otherMoveInProgress(job, source.epicId))
    return { kind: "unconfirmed", reason: "This chat is already moving." };
  if (retry === null) return unconfirmed;
  const owner = currentPlacement(job, source, records, retry);
  if (owner === "conflict") return unconfirmed;
  const waiting = checkHandoff(job, source.epicId);
  if (waiting) return waiting;
  const host = owner?.ownerHostId ?? row.hostId;
  if (!host || cloudDisagrees(job, source, host, evidence.cloud))
    return unconfirmed;
  if (owner && host === evidence.target)
    return atDestination(job, row, evidence.target);
  return atSource(job, row, host, owner);
}

function otherMoveInProgress(job: Job, epicId: string) {
  if (job.status === "checking") return false;
  const live = getChatLiveMove(epicId, job.id);
  return (
    !!readNumberedChatMove(epicId, job.id)?.pending ||
    (live?.phase === "moving" && (job.status !== "moved" || !live.accepted))
  );
}

function checkHandoff(job: Job, epicId: string) {
  if (job.status !== "checking") return null;
  const move = readNumberedChatMove(epicId, job.id);
  const live = getChatLiveMove(epicId, job.id);
  if (
    !move ||
    move.operationId !== job.operationId ||
    move.waitEnded ||
    live?.phase === "failed"
  )
    return {
      ...unconfirmed,
      reason: live?.errorMessage ?? "Couldn’t confirm the move.",
    };
  if (!move.pending) return null;
  return live ? ({ kind: "wait" } as const) : unconfirmed;
}

// The cloud can veto a stale stay, but a tab route (including an optimistic
// destination) cannot confirm a handoff. Only a numbered stay can do that.
function cloudDisagrees(
  job: Job,
  source: ChatOfferSource,
  host: string,
  cloud: Evidence["cloud"],
) {
  const publicId = job.id === source.chatId ? source.publicId : null;
  return cloud?.some(
    (chat) =>
      chat.identity.chatId === job.id &&
      chat.identity.ownerUserId === job.owner &&
      !hasConflictingChatPublicIds(publicId, statedCloudChatPublicId(chat)) &&
      chat.ownerHostId !== host,
  );
}

function atDestination(
  job: Job,
  row: ChatProjection,
  target: string,
): Decision {
  if (job.status === "moving" && !job.attempt) return unconfirmed;
  if (row.hostId !== job.source && row.hostId !== target) return unconfirmed;
  return { kind: "moved" };
}

function atSource(
  job: Job,
  row: ChatProjection,
  host: string,
  owner: NumberedChatStay | null,
): Decision {
  if (job.status === "moved" && owner)
    return { kind: "unconfirmed", reason: "This chat moved again." };
  // chat.continueHere ids are single-use. Recheck an uncertain operation
  // under its original id; a stale source row cannot prove it failed.
  if (
    job.status !== "moving" ||
    job.operationId ||
    host !== job.source ||
    row.hostId !== job.source
  )
    return unconfirmed;
  const reason = unavailable(row);
  return reason ? { kind: "failed", reason } : { kind: "send", stay: owner };
}

function holdsQueue(job: Job) {
  return (
    job.status === "moving" ||
    job.status === "checking" ||
    job.status === "unconfirmed"
  );
}

function sameChat(job: Job, source: ChatOfferSource, row: ChatProjection) {
  if (row.userId !== job.owner || !row.ownedByViewer) return false;
  if (job.id === source.chatId) return row.chatKind === "bot";
  return row.chatKind === "thread" && row.threadOf === source.chatId;
}
