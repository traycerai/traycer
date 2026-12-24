import { useId, useRef, useState } from "react";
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
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useHostQuery, useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { notificationsMutationKeys } from "@/lib/query-keys";

const method = "host.notifications.watch";
const choices: Record<NotificationWatchMode, string> = {
  automatic: "Automatic",
  watch: "Watch",
  mentions: "Mentions only",
  mute: "Mute",
};

export function NotificationWatchDialog({
  epicId,
  taskTitle,
}: {
  readonly epicId: string;
  readonly taskTitle: string;
}) {
  const hostId = useEpicSessionHostId();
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
          <DialogTitle>Notification settings · {taskTitle}</DialogTitle>
          <DialogDescription>
            You automatically watch tasks and factories you create and threads
            you join. A mention alerts you once.
          </DialogDescription>
        </DialogHeader>
        <WatchScope epicId={epicId} hostId={hostId} taskTitle={taskTitle} />
      </DialogContent>
    </Dialog>
  );
}

function WatchScope({
  epicId,
  hostId,
  taskTitle,
}: {
  readonly epicId: string;
  readonly hostId: string;
  readonly taskTitle: string;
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
          className="w-full min-w-0"
        >
          <SelectValue className="min-w-0" />
        </SelectTrigger>
        <SelectContent side="top">
          <SelectItem value="task" className="[&>span:last-child]:min-w-0">
            <span className="min-w-0 truncate">Task · {taskTitle}</span>
          </SelectItem>
          {chats.allIds.map((id) => {
            const chat = chats.byId[id];
            if (chat.chatKind !== "thread" && chat.chatKind !== "bot")
              return null;
            return (
              <SelectItem key={id} value={id}>
                {chat.chatKind === "bot" ? "Bot" : "Thread"} ·{" "}
                {chat.title || "Untitled"}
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
        key={JSON.stringify([target, epicId, scope])}
        hostId={target}
        epicId={epicId}
        chatId={selected?.id ?? null}
      />
    </>
  );
}

function WatchMode({
  epicId,
  hostId,
  chatId,
}: {
  readonly epicId: string;
  readonly hostId: string;
  readonly chatId: string | null;
}) {
  const client = useHostClientForHostId(hostId);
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
      mutationKey: notificationsMutationKeys.watch(),
      scope: { id: JSON.stringify([method, hostId, epicId, chatId]) },
      onSuccess: async () => {
        await current.refetch();
      },
    },
  });
  const saving = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const muteDescriptionId = useId();
  const muteOptionDescriptionId = useId();
  const submit = (mode: NotificationWatchMode, retry: boolean): void => {
    if (saving.current || save.isPending) return;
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
        disabled={save.isPending}
        onValueChange={(value) => {
          if (
            value === "automatic" ||
            value === "watch" ||
            value === "mentions" ||
            value === "mute"
          )
            submit(value, false);
        }}
      >
        <Label htmlFor="notification-watch-level">Notification level</Label>
        <SelectTrigger
          id="notification-watch-level"
          aria-label="Notification level"
          aria-describedby={muteDescriptionId}
          className="w-full"
        >
          <SelectValue />
          {save.isPending ? (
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
        Mute silences mentions too.
      </p>
      {save.isError || retrying ? (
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
            disabled={retrying || save.variables === undefined}
            onClick={() => {
              if (save.variables !== undefined) submit(save.variables, true);
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}
    </>
  );
}
