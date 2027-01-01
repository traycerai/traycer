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
  invalidateTaskLists,
  type ChatMoveResult,
} from "@/hooks/chats/use-chat-continue-here";
import { hostAnswersNow } from "@/hooks/chats/use-chat-move-destinations";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  type ChatLiveMoveState,
  readNumberedChatMove,
  useChatLiveMove,
} from "@/lib/chats/chat-live-move-state";
import { resolveCurrentChatOwnerHostId } from "@/lib/chats/chat-tab-ownership";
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
}
interface Batch {
  target: HostScopeOption;
  jobs: Job[];
}
function titleOf(row: ChatProjection) {
  return displayTitle(
    (!row.isTitleEditedByUser && row.external?.title.trim()) || row.title,
    "thread",
  );
}
function unavailable(row: ChatProjection) {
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
                chatKind === "thread" &&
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
    const service = row?.externalThread ? "chat service" : null;
    return {
      id: item.id,
      title: titleOf(item),
      hostId: item.hostId,
      computer: host?.name ?? "Unknown computer",
      working: working.has(item.id),
      archived: item.archivedAt !== null,
      service: row?.external
        ? connectorProviderLabel(row.external.provider)
        : service,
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
    setBatch({ target, jobs });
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
  target,
  boundary,
}: FolderProps & { workspace: MoveWorkspace; title: string }) {
  return workspace.pairs ? (
    <ChatMoveFolders
      name={title}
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
  return <Folders {...props} title={row.title} workspace={workspace} />;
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
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const finish = useCallback(
    (job: Job, result: ChatMoveResult) => {
      setBatch((previous) => {
        if (!previous || !previous.jobs.includes(job)) return previous;
        const updated = previous.jobs.map((row) =>
          row === job
            ? {
                ...row,
                status: result.kind,
                reason: result.kind === "failed" ? result.reason : undefined,
                operationId:
                  result.kind === "checking" ? result.operationId : undefined,
              }
            : row,
        );
        const next = updated.find((row) => row.status === "queued");
        if (
          updated[0]?.status === "moved" &&
          next &&
          !updated.some((row) => row.status === "moving")
        ) {
          updated[updated.indexOf(next)] = { ...next, status: "moving" };
        }
        return { ...previous, jobs: updated };
      });
    },
    [setBatch],
  );
  function retry(id: string) {
    if (refreshing) return;
    setRefreshing(true);
    void invalidateTaskLists(queryClient, source.epicId, [
      "epic.listCloudChats",
      "epic.listTaskHosts",
      "epic.listChatRecords",
    ])
      .then(() => {
        setBatch(
          (prev) =>
            prev && {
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
            },
        );
      })
      .finally(() => setRefreshing(false));
  }
  return (
    <>
      <MoveProgress
        rows={jobs}
        target={target.name}
        changes={changes}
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
  finish,
}: {
  job: Job;
  source: ChatOfferSource;
  target: HostScopeOption;
  finish: (job: Job, result: ChatMoveResult) => void;
}) {
  const { epicId } = source;
  const queryClient = useQueryClient();
  const bot = job.id === source.chatId;
  const row = useMaybeEpicStore((s) => s.chats.byId[job.id] ?? null, null);
  const records = useMaybeEpicStore((s) => s.chatRecordRefs, null);
  const live = useChatLiveMove(epicId, job.id);
  const started = useRef(false);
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
  });
  useEffect(() => {
    const fail = (reason: string) => finish(job, { kind: "failed", reason });
    const readOwner = () =>
      resolveCurrentChatOwnerHostId({
        queryClient,
        epicId,
        chatId: job.id,
        publicId: bot ? source.publicId : null,
        staleHostId: job.source,
        ownerUserId: job.owner ?? undefined,
      });
    if (job.status === "checking") {
      readOwner();
      const result = confirmation(epicId, job, target.hostId, live);
      if (result) finish(job, result);
      return;
    }
    if (started.current) return;
    started.current = true;
    if (!row || !sameChat(job, source, row)) {
      fail(
        bot
          ? "Bot no longer available."
          : "This is no longer a thread of this bot.",
      );
      return;
    }
    const host = readOwner() ?? row.hostId;
    if (host === target.hostId && job.attempt > 0 && !row.pendingMove) {
      finish(job, { kind: "moved" });
      return;
    }
    if (host !== job.source || row.hostId !== job.source) {
      fail("This chat moved elsewhere.");
      return;
    }
    if (row.pendingMove || live?.phase === "moving") {
      fail("This chat is already moving.");
      return;
    }
    move();
  }, [
    bot,
    epicId,
    finish,
    job,
    live,
    move,
    queryClient,
    records,
    row,
    source,
    target.hostId,
  ]);
  return null;
}

function sameChat(job: Job, source: ChatOfferSource, row: ChatProjection) {
  if (row.userId !== job.owner || !row.ownedByViewer) return false;
  if (job.id === source.chatId) return row.chatKind === "bot";
  return row.chatKind === "thread" && row.threadOf === source.chatId;
}
function confirmation(
  epicId: string,
  job: Job,
  target: string,
  live: ChatLiveMoveState | null,
): ChatMoveResult | null {
  const stay = readNumberedChatMove(epicId, job.id);
  if (
    !stay ||
    stay.operationId !== job.operationId ||
    stay.waitEnded ||
    live?.phase === "failed"
  )
    return {
      kind: "failed",
      reason: live?.errorMessage ?? "Couldn’t confirm the move.",
    };
  // A successful destination snapshot clears the live move before the
  // numbered record arrives. A failed or expired wait sets waitEnded first.
  if (stay.pending)
    return live === null && stay.pending.ownerHostId === target
      ? { kind: "moved" }
      : null;
  if (stay.confirmed?.ownerHostId === target) return { kind: "moved" };
  return { kind: "failed", reason: "The chat moved elsewhere." };
}
