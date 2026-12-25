import {
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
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
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import type {
  BotTelegram,
  TelegramStanding,
} from "@/hooks/bot-connectors/use-bot-telegram";
import type { TelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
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
import { TelegramSetupActions } from "./telegram-setup-actions";
import { telegramSetupStatus } from "./telegram-setup-status";

type Connected = Extract<TelegramStanding, { readonly kind: "connected" }>;

type OpenPanel =
  | { readonly kind: "listening" }
  /** A link for the phone, null while it is made. */
  | { readonly kind: "scan"; readonly url: string | null };

type SetPanel = Dispatch<SetStateAction<OpenPanel | null>>;

function awaitsLink(panel: OpenPanel | null): boolean {
  return panel?.kind === "scan" && panel.url === null;
}

interface InTelegram {
  /** The person's own chat with the bot, which learns there who they are. */
  readonly open: () => void;
  readonly opening: boolean;
  readonly addToGroup: () => void;
}

/** Opens Telegram, or shows a code for the phone where it isn't installed. */
function useInTelegram(connected: Connected, setPanel: SetPanel): InTelegram {
  const openLink = useOpenLink();
  const alive = useLiveFlag(true);
  const installed = useTelegramInstalledQuery();
  const link = useTelegramPersonLinkMutation();
  const slot = useWriteSlot<"open">();
  const here = isMobileApp() || installed.data === true;
  return {
    opening: slot.holder !== null,
    open: () => {
      const release = slot.take("open");
      if (release === null) return;
      if (!here) setPanel({ kind: "scan", url: null });
      link.mutate(connected.installKey, {
        onSuccess: (url) => {
          if (!alive()) return;
          if (here) void openLink(url, "auth", null);
          // A panel closed meanwhile stays closed.
          else
            setPanel((now) => (awaitsLink(now) ? { kind: "scan", url } : now));
        },
        onError: () => {
          setPanel((now) => (awaitsLink(now) ? null : now));
          toast.error("Couldn’t open Telegram. Try again.");
        },
        onSettled: release,
      });
    },
    addToGroup: () => {
      const url = `https://t.me/${connected.username}?startgroup=true`;
      if (here) void openLink(url, "auth", null);
      else setPanel({ kind: "scan", url });
    },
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

interface RowProps {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly telegram: BotTelegram;
  readonly locked: boolean;
  readonly removalsOnly: boolean;
  readonly leave: (then: () => void) => void;
}

/**
 * Telegram's row, from the first press until it is removed. It is one row
 * throughout, so that its status line is heard as it changes.
 */
export function TelegramRow(
  props: RowProps & {
    readonly standing: Exclude<TelegramStanding, { readonly kind: "none" }>;
    readonly press: TelegramCodePress;
  },
): ReactNode {
  const { locked, standing, telegram } = props;
  const [panel, setPanel] = useState<OpenPanel | null>(null);
  const [nameButton, setNameButton] = useState<HTMLButtonElement | null>(null);
  if (standing.kind !== "connected") {
    // What was open doesn't come back with the next bot.
    if (panel !== null) setPanel(null);
    return (
      <ServiceRow
        provider="telegram"
        status={telegramSetupStatus(standing)}
        menu={null}
      >
        <TelegramSetupActions
          telegram={telegram}
          press={props.press}
          locked={locked}
        />
      </ServiceRow>
    );
  }
  const handle = `@${standing.username}`;
  // It answers there: neither switched off nor left without its computer.
  const live = standing.enabled && !props.removalsOnly;
  const notice = live ? noticeFor(telegram) : null;
  const opens = telegram.canEdit && live && notice === null;
  const listening = opens && panel?.kind === "listening";
  return (
    <ServiceRow
      provider="telegram"
      status={
        notice === null ? { text: handle, tone: "plain" } : noticeStatus(notice)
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
      <ConnectedControls
        {...props}
        connected={standing}
        live={live}
        notice={notice}
        panel={panel}
        setPanel={setPanel}
      />
      {listening ? (
        <ListeningPanel
          bot={props.bot}
          botName={props.botName}
          handle={handle}
          anchor={nameButton}
          onClose={() => setPanel(null)}
        />
      ) : null}
    </ServiceRow>
  );
}

interface ConnectedProps extends RowProps {
  readonly connected: Connected;
  readonly live: boolean;
}

/** What a bot that is in Telegram can do: its way in, its switch and "⋯". */
function ConnectedControls(
  props: ConnectedProps & {
    readonly notice: TelegramNotice | null;
    readonly panel: OpenPanel | null;
    readonly setPanel: SetPanel;
  },
): ReactNode {
  const { connected, live, notice, panel, setPanel, telegram } = props;
  const { canEdit } = telegram;
  const phone = useBotEditorSheet();
  const [mainButton, setMainButton] = useState<HTMLButtonElement | null>(null);
  const inTelegram = useInTelegram(connected, setPanel);
  const openInMenu = phone && canEdit;
  return (
    <>
      {live ? (
        <MainButton
          notice={notice}
          hidden={openInMenu}
          locked={props.locked}
          telegram={telegram}
          inTelegram={inTelegram}
          setButton={setMainButton}
        />
      ) : null}
      {canEdit ? (
        <EditorControls
          {...props}
          inTelegram={inTelegram}
          switched={notice === null}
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
    </>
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
          disabled={locked || telegram.busy}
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
            disabled: locked || telegram.removing,
          },
        ]}
        setButton={setMoreButton}
      />
      <ConfirmDestructiveDialog
        open={removing || telegram.removing}
        onOpenChange={setRemoving}
        title={`Remove Telegram from ${props.botName}?`}
        description={removalText(connected)}
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={telegram.removing}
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
        disabled={props.locked || props.telegram.busy}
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
