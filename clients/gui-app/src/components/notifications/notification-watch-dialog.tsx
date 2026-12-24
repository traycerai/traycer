import { useId, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient, type Mutation } from "@tanstack/react-query";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { Bell } from "lucide-react";
import type { NotificationWatchMode } from "@traycer/protocol/host/notifications/contracts";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogHeader,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectItem,
  SelectTrigger,
  SelectContent,
  SelectValue,
} from "@/components/ui/select";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useHostQuery, useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { notificationsMutationKeys } from "@/lib/query-keys";

function selectWatchAttempt(mutation: Mutation) {
  return mutation.state;
}

const method = "host.notifications.watch";
const descriptions: Record<NotificationWatchMode, string> = {
  automatic: "Use your automatic notification settings.",
  watch: "Watch for updates and new threads.",
  mentions: "Only mentions alert you.",
  mute: "Mute silences mentions too.",
};

const choices: Record<NotificationWatchMode, string> = {
  automatic: "Automatic",
  watch: "Watch",
  mentions: "Mentions only",
  mute: "Mute",
};

function isWatchMode(value: unknown): value is NotificationWatchMode {
  return (
    value === "automatic" ||
    value === "watch" ||
    value === "mentions" ||
    value === "mute"
  );
}

export function NotificationWatchDialog({
  epicId,
  taskTitle,
}: {
  readonly epicId: string;
  readonly taskTitle: string;
}) {
  const hostId = useEpicSessionHostId();
  const mobile = useIsMobileViewport();
  const supported = useHostSupportsMethod(hostId, method);
  if (!supported || hostId === null) return null;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Notification settings"
        >
          <Bell />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className={mobile ? undefined : "min-w-0 wrap-anywhere"}>
            Notification settings · {taskTitle}
          </DialogTitle>
          <DialogDescription>
            You automatically watch tasks and factories you create and threads
            you join. A mention alerts you once.
          </DialogDescription>
        </DialogHeader>
        <WatchScope
          epicId={epicId}
          hostId={hostId}
          taskTitle={taskTitle}
          mobile={mobile}
        />
      </DialogContent>
    </Dialog>
  );
}

function WatchScope({
  epicId,
  hostId,
  taskTitle,
  mobile,
}: {
  readonly epicId: string;
  readonly hostId: string;
  readonly taskTitle: string;
  readonly mobile: boolean;
}) {
  const chats = useEpicStore((state) => state.chats);
  const [scope, setScope] = useState("task");
  const selected = scope === "task" ? undefined : chats.byId[scope];
  const target = selected?.hostId ?? hostId;
  return (
    <>
      <Select value={selected?.id ?? "task"} onValueChange={setScope}>
        <Label htmlFor="notification-watch-scope">Notifications for</Label>
        <SelectTrigger
          id="notification-watch-scope"
          aria-label="Notifications for"
          className={
            mobile
              ? "w-full min-w-0"
              : "w-full min-w-0 *:data-[slot=select-value]:min-w-0"
          }
        >
          <SelectValue className={mobile ? "min-w-0" : undefined} />
        </SelectTrigger>
        <SelectContent side={mobile ? "top" : "bottom"}>
          <SelectItem value="task" className="[&>span:last-child]:min-w-0">
            <span className="min-w-0 truncate">Task · {taskTitle}</span>
          </SelectItem>
          {chats.allIds.map((id) => {
            const chat = chats.byId[id];
            if (chat.chatKind !== "thread" && chat.chatKind !== "bot")
              return null;
            const label = `${chat.chatKind === "bot" ? "Bot" : "Thread"} · ${chat.title || "Untitled"}`;
            return (
              <SelectItem
                key={id}
                value={id}
                className={mobile ? undefined : "[&>span:last-child]:min-w-0"}
              >
                {mobile ? (
                  label
                ) : (
                  <span className="min-w-0 truncate">{label}</span>
                )}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
      {selected?.chatKind === "thread" ? (
        <p className="text-sm text-muted-foreground">
          This setting takes priority over the bot and task settings.
        </p>
      ) : null}
      <WatchMode
        mobile={mobile}
        key={JSON.stringify([target, epicId, scope])}
        hostId={target}
        epicId={epicId}
        chatId={selected?.id ?? null}
      />
    </>
  );
}

function WatchMode({
  mobile,
  epicId,
  hostId,
  chatId,
}: {
  readonly mobile: boolean;
  readonly epicId: string;
  readonly hostId: string;
  readonly chatId: string | null;
}) {
  const client = useHostClientForHostId(hostId);
  const queryClient = useQueryClient();
  const mutationKey = [
    ...notificationsMutationKeys.watch(),
    hostId,
    epicId,
    chatId,
  ];
  const attempts = useMutationStateOf(
    { mutationKey, exact: true },
    selectWatchAttempt,
  );
  const pending = attempts.some((attempt) => attempt.status === "pending");
  const latestAttempt = attempts.at(-1);
  const retryMode = latestAttempt?.variables;
  const supported = useHostSupportsMethod(hostId, method);
  const current = useHostQuery<HostRpcRegistry, typeof method>({
    client,
    method,
    params: { epicId, chatId },
    cacheKeyIdentity: undefined,
    options: { enabled: supported && client !== null },
  });
  const save = useHostMutation<
    HostRpcRegistry,
    typeof method,
    unknown,
    NotificationWatchMode
  >({
    client,
    method,
    mapVariables: (mode) => ({ epicId, chatId, mode }),
    options: {
      mutationKey,
      scope: { id: JSON.stringify([method, hostId, epicId, chatId]) },
      onSuccess: async () => {
        await current.refetch();
      },
    },
  });
  const saving = useRef(false);
  const retryFocused = useRef(false);
  const levelRef = useRef<HTMLButtonElement>(null);
  const [retrying, setRetrying] = useState(false);
  const showRetry = latestAttempt?.status === "error" || retrying;
  useLayoutEffect(() => {
    if (!showRetry && retryFocused.current) {
      retryFocused.current = false;
      levelRef.current?.focus();
    }
  }, [showRetry]);
  const muteDescriptionId = useId();
  const muteOptionDescriptionId = useId();
  const submit = (mode: NotificationWatchMode, retry: boolean): void => {
    if (
      saving.current ||
      queryClient.isMutating({ mutationKey, exact: true }) > 0
    )
      return;
    saving.current = true;
    if (retry) setRetrying(true);
    void save.mutateAsync(mode).then(
      () => {
        saving.current = false;
        setRetrying(false);
      },
      () => {
        saving.current = false;
        setRetrying(false);
      },
    );
  };
  if (!supported || client === null)
    return (
      <p role="alert">
        Notification settings are unavailable on this computer.
      </p>
    );
  if (current.isError)
    return (
      <>
        <p role="alert">Couldn’t load notification settings.</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={current.isFetching}
          onClick={() => {
            void current.refetch();
          }}
        >
          Retry
        </Button>
      </>
    );
  if (!current.data)
    return (
      <p role="status">
        Loading settings{" "}
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      </p>
    );
  return (
    <>
      <Select
        value={current.data.mode}
        disabled={pending}
        onValueChange={(value) => {
          if (isWatchMode(value)) submit(value, false);
        }}
      >
        <Label htmlFor="notification-watch-level">Notification level</Label>
        <SelectTrigger
          ref={levelRef}
          id="notification-watch-level"
          aria-label="Notification level"
          aria-describedby={muteDescriptionId}
          className="w-full"
        >
          <SelectValue />
          {pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </SelectTrigger>
        <SelectContent>
          {Object.entries(choices).map(([id, label]) => (
            <SelectItem
              key={id}
              value={id}
              aria-describedby={
                id === "mute" ? muteOptionDescriptionId : undefined
              }
            >
              {label}
            </SelectItem>
          ))}
          <span id={muteOptionDescriptionId} className="sr-only">
            Mute silences mentions too.
          </span>
        </SelectContent>
      </Select>
      <p id={muteDescriptionId} className="text-sm text-muted-foreground">
        {mobile
          ? "Mute silences mentions too."
          : descriptions[current.data.mode]}
      </p>
      {showRetry ? (
        <div role="alert" className="flex items-center gap-2">
          <span>
            {retrying
              ? "Saving notification settings…"
              : "Couldn’t save your notification settings."}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={retrying || !isWatchMode(retryMode)}
            onFocus={() => {
              retryFocused.current = true;
            }}
            onBlur={() => {
              retryFocused.current = false;
            }}
            onClick={() => {
              if (!retrying && isWatchMode(retryMode)) submit(retryMode, true);
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}
    </>
  );
}
