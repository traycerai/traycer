import type { ReactNode } from "react";
import { ArrowUpRight, Check, Copy, Trash2 } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { useLinearWorkspaceUrl } from "@/hooks/bot-connectors/use-linear-workspace-url";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenLink } from "@/lib/links/open-link";
import { linearHandle, linearStatus } from "./linear-row-model";
import { LinearTeams } from "./linear-teams";
import { BotListeningPanel } from "./listening/bot-listening-panel";
import { useBotListening } from "./listening/use-bot-listening";
import type { MentionService } from "./mention-model";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
} from "./service-row";
import type { BotMentionsForm } from "./use-bot-mentions";

export interface LinearChannelArgs {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  /** The bot's own computer, whose environment Linear is connected in. */
  readonly hostId: string;
  readonly mentions: BotMentionsForm;
  /** The window holds every control. */
  readonly disabled: boolean;
  /** Linear can't be asked for here, not even to learn who can connect it. */
  readonly addLocked: boolean;
  /** Nothing here can be changed. */
  readonly locked: boolean;
  /** Not even the bot's place in Linear can be taken away. */
  readonly removeLocked: boolean;
  readonly sandboxRemoved: boolean;
  /** Closes the editor's other panels, then runs `then`. */
  readonly leaveOthers: (then: () => void) => void;
  readonly onConnect: () => void;
}

/** Somebody who can't connect Linear asked for it: who can, and what to send them. */
export function LinearRequestRow(props: {
  readonly whoCanConnect: string;
  readonly text: string | null;
}): ReactNode {
  return (
    <ServiceRow
      provider="linear"
      status={{
        text: `${props.whoCanConnect} can connect Linear`,
        tone: "plain",
      }}
      menu={null}
    >
      <CopyRequest text={props.text} />
    </ServiceRow>
  );
}

function CopyRequest(props: { readonly text: string | null }): ReactNode {
  const { text } = props;
  const { copied, copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  if (text === null) return null;
  return (
    <ServiceRowButton quiet={false} onClick={() => copy(text)}>
      {copied ? <Check aria-hidden /> : null}
      {copied ? "Copied" : "Copy request"}
    </ServiceRowButton>
  );
}

export function LinearChannelRow(
  props: LinearChannelArgs & {
    readonly linear: MentionService;
    /** What the server says of Linear beyond the bot's name there. */
    readonly service: ChatService | null;
  },
): ReactNode {
  const { bot, linear, mentions, locked } = props;
  const { names, pending } = mentions;
  const url = useLinearWorkspaceUrl(props.hostId);
  const openLink = useOpenLink();
  const clipboard = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  const listening = useBotListening({
    bot,
    provider: "linear",
    connected: true,
    disabled: props.disabled,
    locked,
    settings: (
      <LinearTeams
        bot={bot}
        form={mentions}
        service={linear}
        profile={props.botName}
        locked={locked || pending || names.pending}
      />
    ),
    leaveOthers: props.leaveOthers,
  });
  const handle = linearHandle(linear, names);
  const remove: ServiceRowAction = {
    icon: Trash2,
    label: "Remove from Linear",
    external: false,
    destructive: true,
    disabled: props.removeLocked || pending || names.opening,
    onSelect: () => mentions.toggle(linear, false),
  };
  const actions: readonly ServiceRowAction[] =
    handle === null
      ? [remove]
      : [
          {
            icon: Copy,
            label: `Copy ${handle}`,
            external: false,
            destructive: false,
            disabled: false,
            onSelect: () => clipboard.copy(handle),
          },
          remove,
        ];
  return (
    <>
      <ServiceRow
        provider="linear"
        status={linearStatus(handle, pending || linear.naming, props.service)}
        menu={listening.menu}
      >
        <ServiceRowButton
          quiet={false}
          onClick={(event) => void openLink(url, "app", event)}
        >
          Open in Linear
          <ArrowUpRight aria-hidden />
        </ServiceRowButton>
        <ServiceRowActions
          provider="linear"
          handle={handle ?? props.botName}
          actions={actions}
        />
      </ServiceRow>
      {listening.panel === null ? null : (
        <BotListeningPanel {...listening.panel} />
      )}
    </>
  );
}
