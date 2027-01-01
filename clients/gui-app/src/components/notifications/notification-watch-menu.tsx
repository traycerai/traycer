import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { Bell, BellOff } from "lucide-react";
import type { NotificationWatchMode } from "@traycer/protocol/host/notifications/contracts";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuItem,
} from "@/components/ui/context-menu";

import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostQuery, useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import { toastFromHostError } from "@/lib/host-error-toast";
import { notificationsMutationKeys } from "@/lib/query-keys";

const method = "host.notifications.watch";
const choices: Record<NotificationWatchMode, string> = {
  automatic: "Automatic",
  watch: "Watch",
  mentions: "Mentions only",
  mute: "Mute",
};

export interface WatchTarget {
  readonly epicId: string;
  readonly chatId: string | null;
  readonly hostId: string | null;
}
type Surface = "dropdown" | "context" | "indicator" | "described-indicator";

export function NotificationWatch(
  props: WatchTarget & { readonly surface: Surface },
) {
  const session = useEpicSessionHostId();
  const hostId = props.hostId ?? session;
  const supported = useHostSupportsMethod(hostId, method);
  if (!supported || hostId === null) return null;
  return (
    <WatchSurface
      {...props}
      hostId={hostId}
      key={JSON.stringify([hostId, props.epicId, props.chatId])}
    />
  );
}

function WatchSurface({
  epicId,
  hostId,
  chatId,
  surface,
}: WatchTarget & { readonly hostId: string; readonly surface: Surface }) {
  const client = useHostClientForHostId(hostId);
  const indicator =
    surface === "indicator" || surface === "described-indicator";
  const current = useHostQuery<HostRpcRegistry, typeof method>({
    client,
    method,
    params: { epicId, chatId },
    cacheKeyIdentity: undefined,
    options: {
      enabled: client !== null,
      staleTime: indicator ? 60000 : 0,
    },
  });
  const saving =
    useIsMutatingOf({
      mutationKey: notificationsMutationKeys.watch(hostId, epicId, chatId),
      exact: true,
    }) > 0;
  if (client === null) return null;
  if (indicator)
    return (
      <WatchIndicator
        described={surface === "described-indicator"}
        saving={saving}
        mode={current.data?.mode}
      />
    );
  const dropdown = surface === "dropdown";
  const Sub = dropdown ? DropdownMenuSub : ContextMenuSub;
  const Trigger = dropdown ? DropdownMenuSubTrigger : ContextMenuSubTrigger;
  const Content = dropdown ? DropdownMenuSubContent : ContextMenuSubContent;
  const Item = dropdown ? DropdownMenuItem : ContextMenuItem;
  return (
    <Sub>
      <Trigger>
        <Bell className="size-3.5" />
        Notifications{" "}
        {saving ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Trigger>
      <Content>
        {current.isError ? (
          <Item
            onSelect={(event) => {
              event.preventDefault();
              void current.refetch();
            }}
          >
            Couldn’t load settings. Try again
          </Item>
        ) : null}
        {!current.isError && current.data ? (
          <WatchChoices
            epicId={epicId}
            hostId={hostId}
            chatId={chatId}
            dropdown={dropdown}
            saving={saving}
            mode={current.data.mode}
            refresh={async () => {
              await current.refetch();
            }}
          />
        ) : null}
        {!current.isError && !current.data && (
          <Item disabled>
            Loading settings{" "}
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          </Item>
        )}
      </Content>
    </Sub>
  );
}

function WatchChoices({
  epicId,
  hostId,
  chatId,
  dropdown,
  saving,
  mode,
  refresh,
}: WatchTarget & {
  readonly dropdown: boolean;
  readonly saving: boolean;
  readonly hostId: string;
  readonly mode: NotificationWatchMode;
  readonly refresh: () => Promise<void>;
}) {
  const client = useHostClientForHostId(hostId);
  const save = useHostMutation<
    HostRpcRegistry,
    typeof method,
    unknown,
    NotificationWatchMode
  >({
    client,
    method,
    mapVariables: (next) => ({ epicId, chatId, mode: next }),
    options: {
      mutationKey: notificationsMutationKeys.watch(hostId, epicId, chatId),
      scope: { id: JSON.stringify([method, hostId, epicId, chatId]) },
      onSuccess: refresh,
      onError: (error) =>
        toastFromHostError(error, "Couldn’t save notification settings."),
    },
  });
  // Nothing changes a chat before the task's own list names it.
  const closed = useChatsDrawnAhead() || saving || save.isPending;
  const Group = dropdown ? DropdownMenuRadioGroup : ContextMenuRadioGroup;
  const Radio = dropdown ? DropdownMenuRadioItem : ContextMenuRadioItem;
  return (
    <Group
      value={mode}
      onValueChange={(next) => {
        if (
          next !== mode &&
          (next === "automatic" ||
            next === "watch" ||
            next === "mentions" ||
            next === "mute")
        )
          save.mutate(next);
      }}
    >
      {Object.entries(choices).map(([value, label]) => (
        <Radio key={value} value={value} disabled={closed}>
          {label}
        </Radio>
      ))}
    </Group>
  );
}

function WatchIndicator({
  described,
  saving,
  mode,
}: {
  readonly described: boolean;
  readonly saving: boolean;
  readonly mode: NotificationWatchMode | undefined;
}) {
  if (saving)
    return (
      <span role="status" aria-label="Saving notification settings">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      </span>
    );
  if (mode !== "mute") return null;
  if (!described)
    return (
      <BellOff
        className="size-3.5 shrink-0 text-muted-foreground"
        role="img"
        aria-label="Notifications muted"
      />
    );
  return (
    <span
      role="img"
      aria-label="Notifications muted"
      className="shrink-0 text-muted-foreground"
    >
      <BellOff className="size-3.5" aria-hidden />
      <span className="sr-only">Notifications muted</span>
    </span>
  );
}
