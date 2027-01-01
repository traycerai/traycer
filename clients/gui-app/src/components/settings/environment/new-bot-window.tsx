import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, Plus, Search } from "lucide-react";
import { TaskPickerTime } from "@/components/epics/task-picker-time";
import { historyRowTimeMs } from "@/components/home/data/home-page.data";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import type { PermissionMode } from "@/components/home/data/landing-options";
import { PermissionsPicker } from "@/components/home/pickers/permissions-picker";
import { useHeldTaskStatus } from "@/components/task-bots/use-usage-bot-status";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useHistoryQuery } from "@/hooks/home/use-history-query";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { useSelectionAuthorityAttached } from "@/hooks/host/use-selection-authority-attached";
import { canStartHostDraft } from "@/hooks/host/use-start-host-landing-draft";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useLandingDraftHostPin } from "@/hooks/host/use-composer-surface-host-pin";
import { isEditableRole } from "@/lib/epic-permissions";
import { pressedHost, type PressedHost } from "@/lib/host/host-owner";
import { useHostBinding } from "@/lib/host/runtime";
import { DEFAULT_HISTORY_SEARCH } from "@/lib/history-search";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { HELD_TASK_DEADLINE_MS } from "./held-task-deadline";
import { HeldTaskSession } from "./held-task-session";
import { NewBotWindowContext, type NewBotRequest } from "./new-bot-context";
import { sendNewBotInNewTask, sendNewBotInTask } from "./send-new-bot";

/** Where the new bot goes: a task, or a new one on this computer. */
type NewBotPlace =
  | { readonly kind: "task"; readonly taskId: string; readonly title: string }
  | { readonly kind: "new-task"; readonly hostId: string };

/** Holds one `NewBotWindow` over the Connectors page, outliving list redraws. */
export function NewBotWindowHost(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [opened, setOpened] = useState<NewBotRequest | null>(null);
  const isOpen = opened !== null;
  const control = useMemo(
    () => ({
      open: (request: NewBotRequest): void =>
        setOpened((current) => current ?? request),
      opened: isOpen,
    }),
    [isOpen],
  );
  return (
    <NewBotWindowContext value={control}>
      {props.children}
      {opened === null ? null : (
        <NewBotWindow
          environmentId={opened.environmentId}
          service={opened.service}
          message={opened.message}
          opener={opened.opener}
          onClose={() => setOpened(null)}
        />
      )}
    </NewBotWindowContext>
  );
}

/**
 * Makes a bot from the Connectors page: first the task it works in, then its
 * first message. Send leaves Settings for the bot's chat.
 */
export function NewBotWindow(props: {
  readonly service?: string;
  readonly environmentId: string;
  /** The first message as it is written for the person. */
  readonly message: string;
  /** What closing gives focus back to. */
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const [place, setPlace] = useState<NewBotPlace | null>(null);
  const [search, setSearch] = useState("");
  const [text, setText] = useState(props.message);
  const [permission, setPermission] = useState<PermissionMode>(
    () => useSettingsStore.getState().defaultPermission,
  );
  const [asking, setAsking] = useState(false);
  const sent = useRef(false);
  const written = text !== props.message && text.trim() !== "";
  const step = {
    selectMessage: text === props.message,
    text,
    onText: setText,
    permission,
    onPermission: setPermission,
    onBack: () => setPlace(null),
    onSent: () => {
      sent.current = true;
      props.onClose();
    },
  };
  const defaultTitle = place === null ? "New bot: choose a task" : "New bot";
  return (
    <NewBotFrame
      title={props.service ? `New bot for ${props.service}` : defaultTitle}
      detail={place === null ? null : placeTitle(place)}
      wide={place !== null}
      opener={props.opener}
      onCloseAutoFocus={(event) => {
        if (sent.current) event.preventDefault();
      }}
      onClose={() => {
        if (written) setAsking(true);
        else props.onClose();
      }}
    >
      {place === null ? (
        <TaskStep
          showLabel={props.service !== undefined}
          environmentId={props.environmentId}
          search={search}
          onSearch={setSearch}
          onChoose={setPlace}
        />
      ) : null}
      {place?.kind === "task" ? (
        <HeldTask key={place.taskId} taskId={place.taskId}>
          <TaskMessageStep taskId={place.taskId} step={step} asking={asking} />
        </HeldTask>
      ) : null}
      {place?.kind === "new-task" ? (
        <NewTaskMessageStep hostId={place.hostId} step={step} />
      ) : null}
      <ConfirmDestructiveDialog
        open={asking}
        onOpenChange={setAsking}
        title="Discard unsaved changes?"
        description={null}
        cascadeSummary={null}
        actionLabel="Discard changes"
        isPending={false}
        blockedReason={null}
        onConfirm={props.onClose}
      />
    </NewBotFrame>
  );
}

function placeTitle(place: NewBotPlace): string {
  return place.kind === "task" ? place.title : "New task";
}

function NewBotFrame(props: {
  readonly title: string;
  readonly detail: string | null;
  readonly wide: boolean;
  readonly opener: HTMLElement | null;
  readonly onCloseAutoFocus: (event: Event) => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const phone = useBotEditorSheet();
  const change = (open: boolean): void => {
    if (!open) props.onClose();
  };
  const heading = (
    <span className="flex min-w-0 items-baseline gap-3 pe-8">
      <span className="shrink-0">{props.title}</span>
      {props.detail === null ? null : (
        <span className="truncate text-ui-sm font-normal text-muted-foreground">
          {props.detail}
        </span>
      )}
    </span>
  );
  if (phone)
    return (
      <Sheet open onOpenChange={change}>
        <SheetContent
          side="bottom"
          className="pb-safe-bottom"
          aria-describedby={undefined}
          returnFocusTo={props.opener}
          onCloseAutoFocus={props.onCloseAutoFocus}
        >
          <div className="flex min-h-0 min-w-0 flex-col gap-4 p-4">
            <SheetTitle>{heading}</SheetTitle>
            {props.children}
          </div>
        </SheetContent>
      </Sheet>
    );
  return (
    <Dialog open onOpenChange={change}>
      <DialogContent
        layout="padded"
        className={cn(props.wide ? "sm:max-w-2xl" : "sm:max-w-md")}
        aria-describedby={undefined}
        returnFocusTo={props.opener}
        onCloseAutoFocus={props.onCloseAutoFocus}
      >
        <DialogTitle>{heading}</DialogTitle>
        {props.children}
      </DialogContent>
    </Dialog>
  );
}

/** Fewer tasks than this leave the list too short to scroll for more. */
const TASKS_TO_SCROLL = 12;

/** The computer a new task starts on, so that its bot has this connector. */
function useNewTaskHostId(environmentId: string): string | null {
  const hosts = useConfigurationHostListQuery({
    environmentId,
    enabled: true,
    poll: false,
  });
  const leases = useHostLeases();
  const attached = useSelectionAuthorityAttached();
  // Send asks for a lease too, and refuses an online computer without one.
  const ready = (environmentReadData(hosts)?.hosts ?? []).filter(
    (host) =>
      host.reachable && canStartHostDraft(host.hostId, attached, leases, true),
  );
  const composerHostId = useLandingDraftHostPin(null).resolvedHostId;
  const own = ready.find((host) => host.hostId === composerHostId);
  return (own ?? ready.at(0))?.hostId ?? null;
}

function TaskStep(props: {
  readonly showLabel: boolean;
  readonly environmentId: string;
  readonly search: string;
  readonly onSearch: (search: string) => void;
  readonly onChoose: (place: NewBotPlace) => void;
}): ReactNode {
  const { environmentId, search, onChoose } = props;
  const newTaskHostId = useNewTaskHostId(environmentId);
  const tasks = useHistoryQuery({
    search: useMemo(
      () => ({
        ...DEFAULT_HISTORY_SEARCH,
        environmentIds: [environmentId],
        query: search,
      }),
      [environmentId, search],
    ),
    nowMs: null,
    filterOptions: false,
  });
  const items = (tasks.data?.items ?? []).filter(
    (item) => item.taskType === "epic" && isEditableRole(item.permissionRole),
  );
  const { fetchNextPage } = tasks;
  const canLoadMore =
    tasks.hasNextPage && !tasks.isFetchingNextPage && tasks.error === null;
  // A page can hold tasks this person may only read, which aren't listed.
  const tooFew = canLoadMore && items.length < TASKS_TO_SCROLL;
  useEffect(() => {
    if (tooFew) fetchNextPage();
  }, [tooFew, fetchNextPage]);
  const more = (event: UIEvent<HTMLElement>): void => {
    const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
    if (scrollHeight - scrollTop - clientHeight > clientHeight) return;
    if (canLoadMore) fetchNextPage();
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-4">
      {props.showLabel ? (
        <p className="text-ui-sm font-medium">Choose a task</p>
      ) : null}
      <InputGroup>
        <InputGroupAddon>
          <Search aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          aria-label="Search tasks"
          placeholder="Search tasks"
          value={search}
          onChange={(event) => props.onSearch(event.currentTarget.value)}
        />
      </InputGroup>
      <div className="flex min-h-0 min-w-0 flex-col divide-y rounded-lg border">
        <ul
          className="max-h-[50vh] min-w-0 divide-y overflow-y-auto empty:hidden"
          onScroll={more}
        >
          {items.map((item) => {
            const title = historyItemDisplayTitle(item);
            return (
              <li key={item.epicId}>
                <PlaceRow
                  title={title}
                  lastActiveAt={historyRowTimeMs(item, "recent")}
                  onPress={() =>
                    onChoose({ kind: "task", taskId: item.epicId, title })
                  }
                />
              </li>
            );
          })}
        </ul>
        <TasksNotice
          pending={
            tasks.isPending ||
            (items.length === 0 &&
              (tasks.isFetchingNextPage || tasks.cloudPagePending))
          }
          failed={tasks.error !== null}
          none={
            items.length === 0 &&
            (search.trim() !== "" || newTaskHostId === null)
          }
          onRetry={() => void tasks.refetch()}
        />
        {newTaskHostId === null ? null : (
          <PlaceRow
            title="New task"
            lastActiveAt={null}
            onPress={() =>
              onChoose({ kind: "new-task", hostId: newTaskHostId })
            }
          />
        )}
      </div>
    </div>
  );
}

function TasksNotice(props: {
  readonly pending: boolean;
  readonly failed: boolean;
  readonly none: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.pending)
    return (
      <div className="flex min-h-11 items-center px-3">
        <MutedAgentSpinner />
      </div>
    );
  if (props.failed)
    return (
      <div className="flex min-h-11 items-center gap-3 px-3">
        <span role="status" className="text-ui-sm text-destructive">
          Couldn't load tasks.
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="ml-auto"
          onClick={props.onRetry}
        >
          Retry
        </Button>
      </div>
    );
  if (!props.none) return null;
  return (
    <p
      role="status"
      className="flex min-h-11 items-center px-3 text-ui-sm text-muted-foreground"
    >
      No matching tasks
    </p>
  );
}

function PlaceRow(props: {
  readonly title: string;
  readonly lastActiveAt: number | null;
  readonly onPress: () => void;
}): ReactNode {
  const timeId = useId();
  return (
    <button
      type="button"
      aria-label={props.title}
      aria-describedby={props.lastActiveAt === null ? undefined : timeId}
      className="flex min-h-11 w-full min-w-0 items-center gap-3 px-3 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:bg-foreground/8"
      onClick={props.onPress}
    >
      {props.lastActiveAt === null ? (
        <Plus aria-hidden className="size-4 shrink-0" />
      ) : null}
      <span className="min-w-0 flex-1 truncate">{props.title}</span>
      {props.lastActiveAt === null ? null : (
        <TaskPickerTime id={timeId} at={props.lastActiveAt} />
      )}
      <ChevronRight
        aria-hidden
        className="ml-auto size-4 shrink-0 text-muted-foreground"
      />
    </button>
  );
}

interface MessageStep {
  readonly selectMessage: boolean;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly permission: PermissionMode;
  readonly onPermission: (permission: PermissionMode) => void;
  readonly onBack: () => void;
  readonly onSent: () => void;
}

function HeldTask(props: {
  readonly taskId: string;
  readonly children: ReactNode;
}): ReactNode {
  const [holderId] = useState(() => crypto.randomUUID());
  return (
    <HeldTaskSession taskId={props.taskId} holderId={holderId}>
      {props.children}
    </HeldTaskSession>
  );
}

const NOT_SENT = "Couldn't start this bot. Try again.";

function TaskMessageStep(props: {
  readonly taskId: string;
  readonly step: MessageStep;
  readonly asking: boolean;
}): ReactNode {
  const { asking, taskId, step } = props;
  const navigate = useNavigate();
  const status = useHeldTaskStatus();
  const directory = useHostBinding()?.directory;
  /** Every computer's owner at the press, which the send waits with. */
  const [asked, setAsked] = useState<readonly PressedHost[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { take, holder } = useWriteSlot<"send">();
  const drawn = useRef(false);
  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
    };
  }, []);
  const late = useLoadDeadline(
    asked !== null && status === "pending" ? taskId : null,
    HELD_TASK_DEADLINE_MS,
  );
  if (asked !== null && asking) setAsked(null);
  if (asked !== null && (status === "failed" || late)) {
    setAsked(null);
    setFailed(true);
  }
  const wanted = useEffectEvent(() => drawn.current && !asking);
  const send = useEffectEvent((): void => {
    const release = take("send");
    if (release === null) return;
    void sendNewBotInTask(navigate, taskId, step, {
      wanted,
      hosts: asked ?? [],
    })
      .then((didSend) => {
        if (didSend) step.onSent();
      })
      .catch(() => setFailed(true))
      .finally(() => {
        setAsked(null);
        release();
      });
  });
  // The task's own bots say which computer the new one starts on.
  const start = asked !== null && !asking && status === "ready";
  useEffect(() => {
    if (start) send();
  }, [start]);
  return (
    <MessageForm
      step={step}
      sending={asked !== null || holder !== null}
      failed={failed}
      onSend={() => {
        setFailed(false);
        setAsked(
          (directory?.snapshot() ?? []).map((host) => pressedHost(host.hostId)),
        );
      }}
    />
  );
}

function NewTaskMessageStep(props: {
  readonly hostId: string;
  readonly step: MessageStep;
}): ReactNode {
  const { hostId, step } = props;
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  return (
    <MessageForm
      step={step}
      sending={false}
      failed={failed}
      onSend={() => {
        if (sendNewBotInNewTask(navigate, hostId, step)) step.onSent();
        else setFailed(true);
      }}
    />
  );
}

function MessageForm(props: {
  readonly step: MessageStep;
  readonly sending: boolean;
  readonly failed: boolean;
  readonly onSend: () => void;
}): ReactNode {
  const { step, sending } = props;
  const selectMessage = useRef(step.selectMessage);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    element.focus();
    element.setSelectionRange(
      selectMessage.current ? 0 : element.value.length,
      element.value.length,
    );
  }, []);
  return (
    <>
      <Textarea
        ref={box}
        variant="bare"
        aria-label="First message"
        className="max-h-[50vh] min-h-32"
        value={step.text}
        readOnly={sending}
        onChange={(event) => step.onText(event.currentTarget.value)}
      />
      {props.failed ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {NOT_SENT}
        </p>
      ) : null}
      <DialogFooter className="flex-row items-center">
        <PermissionsPicker
          triggerLayout="dialog"
          value={step.permission}
          disabled={sending}
          onChange={step.onPermission}
          supportedPermissionModes={null}
          harnessLabel={null}
          catalogSupportedModes={null}
          hostKnowsAutoMode={null}
          turnActive={false}
          judgeBilling={null}
          closeFocus="trigger"
          interactive={false}
          onOpenPermissionSettings={null}
        />
        <Button
          type="button"
          variant="ghost"
          className="ml-auto"
          onClick={step.onBack}
        >
          Back
        </Button>
        <Button
          type="button"
          disabled={sending || step.text.trim() === ""}
          onClick={props.onSend}
        >
          Send
          {sending ? <MutedAgentSpinner /> : null}
        </Button>
      </DialogFooter>
    </>
  );
}
