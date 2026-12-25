import { useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  Copy,
  Link,
  Plus,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { TelegramNotice } from "@traycer/protocol/environment/connector-telegram";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import type {
  BotTelegram,
  TelegramStanding,
} from "@/hooks/bot-connectors/use-bot-telegram";
import { useTelegramInstalledQuery } from "@/hooks/bot-connectors/use-telegram-installed-query";
import { useTelegramPersonLinkMutation } from "@/hooks/bot-connectors/use-telegram-person-link-mutation";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useOpenLink } from "@/lib/links/open-link";
import { isMobileApp } from "@/lib/mobile-app";
import { ChannelSwitch, ChannelTitle } from "./channel-row";
import { BotListeningPanel } from "./listening/bot-listening-panel";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  ServiceSheetTitle,
  type ServiceRowAction,
  type ServiceRowStatus,
} from "./service-row";
import { TelegramPanel, TelegramScan } from "./telegram-code-panel";

type Connected = Extract<TelegramStanding, { readonly kind: "connected" }>;

type OpenPanel =
  | { readonly kind: "listening" }
  /** A link for the phone, null while it is made. */
  | { readonly kind: "scan"; readonly url: string | null };

interface InTelegram {
  /** The person's own chat with the bot, which learns there who they are. */
  readonly open: () => void;
  readonly opening: boolean;
  readonly addToGroup: () => void;
}

/** Opens Telegram, or shows a code for the phone where it isn't installed. */
function useInTelegram(
  connected: Connected,
  show: (panel: OpenPanel | null) => void,
): InTelegram {
  const openLink = useOpenLink();
  const installed = useTelegramInstalledQuery();
  const link = useTelegramPersonLinkMutation();
  const slot = useWriteSlot<"open">();
  const here = isMobileApp() || installed.data === true;
  const go = (url: string): void => {
    if (here) void openLink(url, "auth", null);
    else show({ kind: "scan", url });
  };
  return {
    opening: slot.holder !== null,
    open: () => {
      const release = slot.take("open");
      if (release === null) return;
      if (!here) show({ kind: "scan", url: null });
      link.mutate(connected.installKey, {
        onSuccess: go,
        onError: () => {
          show(null);
          toast.error("Couldn’t open Telegram. Try again.");
        },
        onSettled: release,
      });
    },
    addToGroup: () => go(`https://t.me/${connected.username}?startgroup=true`),
  };
}

/** What the bot's groups need, for the people who can do something about it. */
function noticeFor({ canEdit, notices }: BotTelegram): TelegramNotice | null {
  return canEdit ? (notices.at(0) ?? null) : null;
}

/** What stands in for the bot's name while its groups need something. */
function noticeStatus(notice: TelegramNotice): ServiceRowStatus {
  switch (notice.kind) {
    case "cannot_read_groups":
      return { text: "Can’t read groups.", tone: "failed" };
    case "rejoin_groups":
      return {
        text:
          notice.count === 1
            ? "Add it again to its group."
            : `Add it again to its ${notice.count} groups.`,
        tone: "plain",
      };
  }
}

/** "Launch team, Support and 2 more", or null for a bot in no group. */
function groupsText(groups: readonly string[]): string | null {
  if (groups.length === 0) return null;
  if (groups.length < 3) return groups.join(" and ");
  return `${groups.slice(0, 2).join(", ")} and ${groups.length - 2} more`;
}

function removalText({ username, groups }: Connected): string {
  const left = groupsText(groups);
  return `@${username} stops answering${left === null ? "" : ` and leaves ${left}`}. It stays in your Telegram until you delete it there.`;
}

interface ConnectedProps {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly telegram: BotTelegram;
  readonly connected: Connected;
  readonly locked: boolean;
  readonly removalsOnly: boolean;
  readonly leave: (then: () => void) => void;
}

/** A bot that is in Telegram: its name there, its switch, and what it can do. */
export function TelegramConnectedRow(props: ConnectedProps): ReactNode {
  const { connected, locked, removalsOnly, telegram } = props;
  const { canEdit } = telegram;
  const phone = useBotEditorSheet();
  const [panel, setPanel] = useState<OpenPanel | null>(null);
  const [nameButton, setNameButton] = useState<HTMLButtonElement | null>(null);
  const [mainButton, setMainButton] = useState<HTMLButtonElement | null>(null);
  const inTelegram = useInTelegram(connected, setPanel);
  // It answers there: neither switched off nor left without its computer.
  const live = connected.enabled && !removalsOnly;
  const notice = live ? noticeFor(telegram) : null;
  const opens = canEdit && live && notice === null;
  const listening = opens && panel?.kind === "listening";
  const openInMenu = phone && canEdit;
  return (
    <ServiceRow
      provider="telegram"
      status={
        notice === null
          ? { text: `@${connected.username}`, tone: "plain" }
          : noticeStatus(notice)
      }
      menu={
        opens
          ? {
              expanded: listening,
              disabled: locked,
              setAnchor: setNameButton,
              onPress: () =>
                props.leave(() =>
                  setPanel(listening ? null : { kind: "listening" }),
                ),
            }
          : null
      }
    >
      {live ? (
        <MainButton
          notice={notice}
          hidden={openInMenu}
          locked={locked}
          telegram={telegram}
          inTelegram={inTelegram}
          setButton={setMainButton}
        />
      ) : null}
      {canEdit ? (
        <EditorControls
          {...props}
          inTelegram={inTelegram}
          live={live}
          switched={notice === null}
        />
      ) : null}
      {listening ? (
        <ListeningPanel
          bot={props.bot}
          botName={props.botName}
          handle={`@${connected.username}`}
          anchor={nameButton}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel?.kind === "scan" ? (
        <TelegramPanel
          anchor={mainButton}
          title={<ChannelTitle provider="telegram" />}
          onClose={() => setPanel(null)}
        >
          <TelegramScan text="Scan to open it on your phone" url={panel.url}>
            {null}
          </TelegramScan>
        </TelegramPanel>
      ) : null}
    </ServiceRow>
  );
}

function ListeningPanel(props: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly handle: string;
  readonly anchor: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <TelegramPanel
      anchor={props.anchor}
      title={
        useBotEditorSheet() ? (
          <ServiceSheetTitle provider="telegram" handle={props.handle} />
        ) : (
          <ChannelTitle provider="telegram" />
        )
      }
      onClose={props.onClose}
    >
      <BotListeningPanel
        bot={props.bot}
        botName={props.botName}
        provider="telegram"
      />
    </TelegramPanel>
  );
}

function rowAction(
  icon: LucideIcon,
  label: string,
  onSelect: () => void,
): ServiceRowAction {
  return {
    icon,
    label,
    external: false,
    destructive: false,
    disabled: false,
    onSelect,
  };
}

/** The switch, "⋯" and the question before Remove. */
function EditorControls(
  props: ConnectedProps & {
    readonly inTelegram: InTelegram;
    readonly live: boolean;
    /** The row has room for its switch: no notice asks for something. */
    readonly switched: boolean;
  },
): ReactNode {
  const { connected, inTelegram, live, locked, telegram } = props;
  const phone = useBotEditorSheet();
  const [moreButton, setMoreButton] = useState<HTMLButtonElement | null>(null);
  const [removing, setRemoving] = useState(false);
  const clipboard = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Copied"),
    onError: () => toast.error("Couldn’t copy. Try again."),
  });
  const handle = `@${connected.username}`;
  const open = rowAction(ArrowUpRight, "Open in Telegram", inTelegram.open);
  const add = rowAction(Plus, "Add to a group", inTelegram.addToGroup);
  return (
    <>
      {props.switched && (connected.enabled || !props.removalsOnly) ? (
        <ChannelSwitch
          provider="telegram"
          checked={connected.enabled}
          disabled={locked}
          onChange={telegram.setEnabled}
        />
      ) : null}
      <ServiceRowActions
        provider="telegram"
        handle={handle}
        actions={[
          ...(phone && live ? [{ ...open, external: true }] : []),
          rowAction(Copy, `Copy ${handle}`, () => clipboard.copy(handle)),
          rowAction(Link, "Copy bot link", () =>
            clipboard.copy(connected.openLink),
          ),
          ...(live ? [{ ...add, external: true }] : []),
          {
            ...rowAction(Trash2, "Remove", () => setRemoving(true)),
            destructive: true,
            disabled: locked,
          },
        ]}
        setButton={setMoreButton}
      />
      <ConfirmDestructiveDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove Telegram from ${props.botName}?`}
        description={removalText(connected)}
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={false}
        blockedReason={null}
        returnFocusTo={moreButton}
        onConfirm={() => {
          setRemoving(false);
          telegram.remove();
        }}
      />
    </>
  );
}

/** The one thing to do first: what a notice asks for, or the bot's chat. */
function MainButton(props: {
  readonly notice: TelegramNotice | null;
  /** Its place is in "⋯", where a phone's row has no room for it. */
  readonly hidden: boolean;
  readonly locked: boolean;
  readonly telegram: BotTelegram;
  readonly inTelegram: InTelegram;
  readonly setButton: (element: HTMLButtonElement | null) => void;
}): ReactNode {
  const { inTelegram, notice, setButton } = props;
  if (notice?.kind === "cannot_read_groups")
    return (
      <ServiceRowButton
        quiet={false}
        ref={setButton}
        disabled={props.locked}
        onClick={props.telegram.enableGroups}
      >
        Turn on
      </ServiceRowButton>
    );
  if (notice?.kind === "rejoin_groups")
    return (
      <ServiceRowButton
        quiet={false}
        ref={setButton}
        onClick={inTelegram.addToGroup}
      >
        Add to a group
        <ArrowUpRight aria-hidden />
      </ServiceRowButton>
    );
  return props.hidden ? null : (
    <ServiceRowButton
      quiet={false}
      ref={setButton}
      disabled={inTelegram.opening}
      onClick={inTelegram.open}
    >
      Open in Telegram
      {inTelegram.opening ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : (
        <ArrowUpRight aria-hidden />
      )}
    </ServiceRowButton>
  );
}
