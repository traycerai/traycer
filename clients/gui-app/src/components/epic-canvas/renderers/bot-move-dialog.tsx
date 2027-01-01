import {
  useCallback,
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
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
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
}
interface Batch {
  bot: Job;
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

function canPlaceBot(bot: ChatProjection | undefined, host: string) {
  return (
    bot?.ownedByViewer &&
    bot.chatKind === "bot" &&
    !bot.pendingMove &&
    bot.hostId === host
  );
}

function moveLabel(there: boolean, count: number) {
  if (!there && count === 0) return "Move bot only";
  return (
    (there ? "Move " : "Move bot and ") +
    count +
    (count === 1 ? " thread" : " threads")
  );
}

export function BotMoveDialog(
  props: MoveDialogProps & {
    botSource: ChatOfferSource;
    botName: string;
    allowFolders: boolean;
    onBatchStart: () => void;
    initialThreads: string[];
    reopen: (host: string, target: string, ids: string[]) => void;
  },
) {
  const { botSource, botName, target, workspace } = props;
  const { epicId, chatId } = botSource;
  const chats = useMaybeEpicStore((s) => s.chats, null);
  const currentBot = chats?.byId[chatId];
  const [initial, setInitial] = useState<ChatProjection[] | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [picks, setPicks] = useState(new Set(props.initialThreads));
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
  if (!initial)
    return props.initialThreads.length ? (
      <MoveDialog
        {...props}
        move={null}
        note="No threads are available to move."
      />
    ) : (
      <MoveDialog {...props} />
    );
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
        restart={(ids, host) =>
          props.reopen(
            host ?? currentBot?.hostId ?? botSource.sourceHostId,
            batch.target.hostId,
            ids,
          )
        }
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
  const there = target?.hostId === botSource.sourceHostId;
  const botBlocked = !canPlaceBot(currentBot, botSource.sourceHostId);
  function canSubmit() {
    return (
      props.move &&
      !botBlocked &&
      (!there || count > 0) &&
      !selected.some((c) => blocked.has(c.id))
    );
  }
  function start() {
    if (!target || !currentBot) return;
    const bot: Job = {
      id: chatId,
      title: botName,
      source: botSource.sourceHostId,
      sourceName: props.source?.name,
      owner: currentBot.userId,
      intent: workspace?.intent,
      status: "moving",
    };
    const jobs = there ? [] : [bot];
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
        status: jobs.length ? "queued" : "moving",
      });
    }
    if (!jobs.length) return;
    props.onBatchStart();
    const skipped = choices
      .filter((row) => picks.has(row.id) && !selected.includes(row))
      .map((row) => ({
        id: row.id,
        note: row.title + " — " + (row.reason ?? "Already there"),
      }));
    setBatch({ target, jobs, skipped, bot });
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
      note={botBlocked ? "Couldn’t confirm where this bot is." : props.note}
      workspace={there ? null : workspace}
      moveLabel={moveLabel(there, count)}
      move={canSubmit() ? start : null}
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
          {there ? (
            <p>
              {botName} is already on {target.name}.
            </p>
          ) : null}
          {changes}
          {target && workspace && props.allowFolders ? (
            <>
              <div className="mt-2 font-medium">Folders on {target.name}</div>
              <div className="min-w-0 divide-y rounded-lg border">
                {!there && (
                  <Folders
                    title={botName}
                    sourceName={props.source?.name}
                    target={target}
                    workspace={workspace}
                    boundary={boundary}
                  />
                )}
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

interface RunProps {
  batch: Batch;
  source: ChatOfferSource;
  close: () => void;
  restart: (ids: string[], host: string | null) => void;
  changes: React.ReactNode;
}

function RunBatch({ batch, source, close, changes, restart }: RunProps) {
  const { target } = batch;
  const [jobs, setJobs] = useState(batch.jobs);
  const active = jobs.find(
    (row) => row.status === "moving" || row.status === "checking",
  );
  const finish = useCallback((job: Job, result: ChatMoveResult) => {
    setJobs((rows) => {
      const index = rows.indexOf(job);
      if (index < 0) return rows;
      const next = rows.slice();
      next[index] = {
        ...job,
        status: result.kind,
        alreadyThere: result.kind === "moved" && result.alreadyThere,
        reason: "reason" in result ? result.reason : undefined,
      };
      if (result.kind === "moved" && next[index + 1])
        next[index + 1] = { ...next[index + 1], status: "moving" };
      return next;
    });
  }, []);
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
        restart={() =>
          restart(
            jobs
              .filter((j) => j.id !== source.chatId && j.status !== "moved")
              .map((j) => j.id),
            null,
          )
        }
        close={close}
      />
      {active ? (
        <RunMove
          key={active.id}
          job={active}
          source={source}
          target={target}
          finish={finish}
          skippedBot={
            active === batch.jobs[0] && active !== batch.bot ? batch.bot : null
          }
          review={(host) =>
            restart(
              jobs.map((row) => row.id),
              host,
            )
          }
        />
      ) : null}
    </>
  );
}
function RunMove({
  job,
  source,
  target,
  finish,
  skippedBot,
  review,
}: {
  skippedBot: Job | null;
  review: (host: string | null) => void;
  job: Job;
  source: ChatOfferSource;
  target: HostScopeOption;
  finish: (job: Job, result: ChatMoveResult) => void;
}) {
  const { epicId } = source;
  const bot = job.id === source.chatId;
  const handle = useMaybeOpenEpicHandle();
  const queryClient = useQueryClient();
  const sourceHost = useHostOptions().hosts.find(
    (h) => h.hostId === job.source,
  );
  const sourceOnline = useRef(false);
  useLayoutEffect(() => {
    sourceOnline.current = !!sourceHost && hostAnswersNow(sourceHost);
  }, [sourceHost]);
  const records = useMaybeEpicStore((s) => s.chatRecordRefs, null);
  const live = useChatLiveMove(epicId, job.id);
  const started = useRef(false);

  const check = useCallback(
    (subject: Job, expected: string) => {
      const state = handle?.store.getState();
      const row = state?.chats.byId[subject.id];
      if (!row || !sameChat(subject, source, row))
        return {
          kind: "failed" as const,
          reason:
            subject.id === source.chatId
              ? "Bot no longer available."
              : "This is no longer a thread of this bot.",
        };
      const stay = currentPlacement(
        subject,
        source,
        state.chatRecordRefs.byKey,
      );
      const cloud = readCachedCloudChatsForTask(
        queryClient,
        epicId,
        handle ? getEpicSessionHandleHostId(handle) : null,
      );
      if (
        stay === "conflict" ||
        row.pendingMove ||
        (stay && stay.ownerHostId !== expected) ||
        cloudDisagrees(subject, source, expected, cloud)
      )
        return unconfirmed;
      if (expected === target.hostId) return confirmArrival(row, subject, stay);
      return checkDeparture(row, subject, epicId, stay);
    },
    [epicId, handle, queryClient, source, target.hostId],
  );

  const { move, moving } = useChatMove({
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
    onResult: (result) => {
      if (result.kind !== "moved") return finish(job, result);
      if (readNumberedChatMove(epicId, job.id)?.waitEnded)
        return finish(job, unconfirmed);
      const confirmed = check(job, target.hostId);
      finish(job, confirmed.kind === "moved" ? result : unconfirmed);
    },
    beforeSend: (send) => {
      if (skippedBot) {
        const arrival = check(skippedBot, target.hostId);
        const stay = readNumberedChatMove(epicId, skippedBot.id);
        const current = getChatLiveMove(epicId, skippedBot.id);
        if (
          arrival.kind !== "moved" ||
          stay?.pending ||
          (current?.phase === "moving" &&
            current.targetHostId !== target.hostId)
        )
          return review(stay?.confirmed?.ownerHostId ?? null);
      }
      const result = check(job, job.source);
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
    },
  });
  useEffect(() => {
    if (moving && readNumberedChatMove(epicId, job.id)?.waitEnded)
      return finish(job, unconfirmed);
    if (job.status === "checking") {
      const result = check(job, target.hostId);
      const stay = readNumberedChatMove(epicId, job.id);
      if (!stay || stay.waitEnded || live?.phase === "failed")
        finish(job, unconfirmed);
      else if (!stay.pending)
        finish(job, result.kind === "moved" ? result : unconfirmed);
      else if (!live) finish(job, unconfirmed);
      return;
    }
    if (started.current) return;
    started.current = true;
    move();
  }, [job, move, moving, live, records, finish, check, target.hostId, epicId]);
  return null;
}
function confirmArrival(
  row: ChatProjection,
  job: Job,
  stay: NumberedChatStay | null,
) {
  if (!stay || (row.hostId !== job.source && row.hostId !== stay.ownerHostId))
    return unconfirmed;
  return { kind: "moved" } as const;
}

function checkDeparture(
  row: ChatProjection,
  job: Job,
  epicId: string,
  stay: NumberedChatStay | null,
) {
  if (
    row.hostId !== job.source ||
    getChatLiveMove(epicId, job.id)?.phase === "moving" ||
    readNumberedChatMove(epicId, job.id)?.pending
  )
    return unconfirmed;
  const reason = unavailable(row);
  return reason
    ? { kind: "failed" as const, reason }
    : { kind: "send" as const, stay };
}

function numberedStay(
  record: Pick<
    ChatRecordRefRow,
    "ownerEpoch" | "ownerUserId" | "pendingMove" | "publicId"
  >,
  ownerHostId: string | null,
  publicId: string | null | undefined,
): NumberedChatStay | null {
  if (
    record.pendingMove ||
    typeof record.ownerEpoch !== "number" ||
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
    const stay = numberedStay(ref, ref.hostId, publicId);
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
): Placement {
  const { epicId } = source;
  let newest = readNumberedChatMove(epicId, job.id)?.confirmed ?? null;
  if (newest && newest.ownerUserId !== job.owner) return "conflict";
  const candidates = taskStays(job, source, records);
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
  return newest;
}

const unconfirmed = {
  kind: "unconfirmed",
  reason: "Couldn’t confirm where this chat is.",
} as const;

function cloudDisagrees(
  job: Job,
  source: ChatOfferSource,
  host: string,
  cloud: readonly CloudChatSummary[] | undefined,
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

function sameChat(job: Job, source: ChatOfferSource, row: ChatProjection) {
  if (row.userId !== job.owner || !row.ownedByViewer) return false;
  if (job.id === source.chatId) return row.chatKind === "bot";
  return row.chatKind === "thread" && row.threadOf === source.chatId;
}
