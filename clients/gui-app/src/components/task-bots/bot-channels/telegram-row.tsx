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
import { Button } from "@/components/ui/button";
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
import type { LinkKind } from "@/lib/links/link-kind";
import { useOpenLink } from "@/lib/links/open-link";
import { isMobileApp } from "@/lib/mobile-app";
import { ChannelSwitch, ChannelTitle } from "./channel-row";
import { BotListeningPanel } from "./listening/bot-listening-panel";
import { useBotListening } from "./listening/use-bot-listening";
import { useServiceNameEditor } from "./service-name-dialog";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
  type ServiceRowStatus,
} from "./service-row";
import { TelegramPanel, TelegramScan } from "./telegram-code-panel";
import { TelegramSetupActions } from "./telegram-setup-actions";
import { telegramSetupStatus } from "./telegram-setup-status";

type Connected = Extract<TelegramStanding, { readonly kind: "connected" }>;

/** A link for the phone to scan, null while it is made. */
interface Scan {
  readonly url: string | null;
  readonly kind: LinkKind;
}

interface ScanPanel {
  readonly scan: Scan | null;
  readonly setScan: Dispatch<SetStateAction<Scan | null>>;
  /** Closes the row's other panel. */
  readonly closeListening: () => void;
}

interface InTelegram {
  /** The person's own chat with the bot, which learns there who they are. */
  readonly open: () => void;
  readonly opening: boolean;
  readonly addToGroup: () => void;
}

/** Opens Telegram, or shows a code for the phone where it isn't installed. */
function useInTelegram(
  connected: Connected,
  { setScan, closeListening }: ScanPanel,
): InTelegram {
  const openLink = useOpenLink();
  const alive = useLiveFlag(true);
  const installed = useTelegramInstalledQuery();
  const link = useTelegramPersonLinkMutation();
  const slot = useWriteSlot<"open">();
  const here = isMobileApp() || installed.data === true;
  const show = (scan: Scan): void => {
    closeListening();
    setScan(scan);
  };
  return {
    opening: slot.holder !== null,
    open: () => {
      const release = slot.take("open");
      if (release === null) return;
      if (!here) show({ url: null, kind: "service" });
      link.mutate(connected.installKey, {
        onSuccess: (url) => {
          if (!alive()) return;
          if (here) void openLink(url, "service", null);
          // A panel closed meanwhile stays closed.
          else setScan((now) => (now?.url === null ? { ...now, url } : now));
        },
        onError: () => {
          setScan((now) => (now?.url === null ? null : now));
          toast.error("Couldn’t open Telegram. Try again.");
        },
        onSettled: release,
      });
    },
    addToGroup: () => {
      const url = `https://t.me/${connected.username}?startgroup=true`;
      if (here) void openLink(url, "auth", null);
      else show({ url, kind: "auth" });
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

function removalText(
  { username, groups, enabled }: Connected,
  showSwitch: boolean,
): string {
  const left = groupsText(groups);
  const keep =
    showSwitch && enabled
      ? ` To keep @${username}, switch it off instead.`
      : "";
  return `@${username} stops answering${left === null ? "" : ` and leaves ${left}`}. It stays in your Telegram until you delete it there. If you add the bot to Telegram again, it gets a new @name.${keep}`;
}

interface RowProps {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly telegram: BotTelegram;
  readonly locked: boolean;
  readonly removalsOnly: boolean;
  readonly leave: (then: () => void) => void;
}

interface TelegramRowProps extends RowProps {
  readonly standing: Exclude<TelegramStanding, { readonly kind: "none" }>;
  readonly press: TelegramCodePress;
}

function useTelegramName(
  props: TelegramRowProps,
  notice: TelegramNotice | null,
) {
  const { locked, standing, telegram } = props;
  const phone = useBotEditorSheet();
  const editor = useServiceNameEditor({
    bot: props.bot,
    provider: "telegram",
    installKey:
      standing.kind === "connected" && telegram.canEdit && !props.removalsOnly
        ? standing.installKey
        : null,
    disabled: locked || telegram.busy,
    onConnect: () => props.leave(() => props.press.press(false)),
  });
  const handle = standing.kind === "connected" ? `@${standing.username}` : "";
  const name = editor.name?.name;
  const username =
    name && notice === null && !editor.pending ? (
      <TelegramUsername handle={handle} phone={phone} />
    ) : null;

  const status: ServiceRowStatus =
    editor.pending ??
    (notice === null
      ? {
          text: name ?? handle,
          tone: "plain",
          suffix: phone ? null : username,
        }
      : noticeStatus(notice));
  return { editor, handle, name, status, below: phone ? username : null };
}

/**
 * Telegram's row, from the first press until it is removed. It is one row
 * throughout, so that its status line is heard as it changes.
 */
export function TelegramRow(props: TelegramRowProps): ReactNode {
  const { locked, standing, telegram } = props;
  const [scan, setScan] = useState<Scan | null>(null);
  // It answers there: neither switched off nor left without its computer.
  const live =
    standing.kind === "connected" && standing.enabled && !props.removalsOnly;
  const notice = live ? noticeFor(telegram) : null;
  const { editor, handle, name, status, below } = useTelegramName(
    props,
    notice,
  );
  const listening = useBotListening({
    bot: props.bot,
    provider: "telegram",
    installKey: null,
    mentionsOnly: false,
    first: true,
    connected: live,
    pauseOnly: !telegram.canEdit || notice !== null,
    teams: null,
    disabled: locked,
    locked: locked || !telegram.canEdit,
    leaveOthers: (then) =>
      props.leave(() => {
        setScan(null);
        then();
      }),
  });
  if (standing.kind !== "connected") {
    // What was open doesn't come back with the next bot.
    if (scan !== null) setScan(null);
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
  return (
    <ServiceRow
      provider="telegram"
      status={status}
      below={
        <>
          {below}
          {editor.refusal}
        </>
      }
      menu={listening.menu}
      pause={listening.pause}
    >
      {editor.dialog}
      <ConnectedControls
        {...props}
        rename={editor.actions}
        connected={standing}
        live={live}
        notice={notice}
        panel={{
          scan,
          setScan,
          closeListening: () => listening.panel?.onClose(),
        }}
      />
      {listening.panel === null ? null : (
        <BotListeningPanel
          {...listening.panel}
          about={{ name: name ?? props.botName, handle }}
        />
      )}
    </ServiceRow>
  );
}

function TelegramUsername({
  handle,
  phone,
}: {
  readonly handle: string;
  readonly phone: boolean;
}): ReactNode {
  const clipboard = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Copied"),
    onError: () => toast.error("Couldn’t copy. Try again."),
  });
  return (
    <span className="flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground sm:text-ui-sm">
      {phone ? null : <span> · </span>}
      <span className="min-w-0 wrap-anywhere">{handle}</span>
      <Button
        type="button"
        variant="muted"
        size={phone ? "icon-sm-touch" : "icon-xs"}
        className="relative"
        aria-label={`Copy ${handle}`}
        onClick={() => clipboard.copy(handle)}
      >
        <Copy aria-hidden />
      </Button>
    </span>
  );
}

interface ConnectedProps extends RowProps {
  readonly rename: readonly ServiceRowAction[];
  readonly connected: Connected;
  readonly live: boolean;
}

/** What a bot that is in Telegram can do: its way in, its switch and "⋯". */
function ConnectedControls(
  props: ConnectedProps & {
    readonly notice: TelegramNotice | null;
    readonly panel: ScanPanel;
  },
): ReactNode {
  const { connected, live, notice, panel, telegram } = props;
  const { canEdit } = telegram;
  const phone = useBotEditorSheet();
  const [mainButton, setMainButton] = useState<HTMLButtonElement | null>(null);
  const inTelegram = useInTelegram(connected, panel);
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
      {panel.scan === null ? null : (
        <TelegramPanel
          anchor={mainButton}
          title={<ChannelTitle provider="telegram" />}
          onClose={() => panel.setScan(null)}
        >
          <TelegramScan
            title="Continue in Telegram"
            url={panel.scan.url}
            kind={panel.scan.kind}
          >
            {null}
          </TelegramScan>
        </TelegramPanel>
      )}
    </>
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
  /** Closed again, a Remove that waits for another write still runs. */
  const [question, setQuestion] = useState<"closed" | "asked" | "confirmed">(
    "closed",
  );
  const clipboard = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Copied"),
    onError: () => toast.error("Couldn’t copy. Try again."),
  });
  const handle = `@${connected.username}`;
  const open = rowAction(ArrowUpRight, "Open in Telegram", inTelegram.open);
  const add = rowAction(Plus, "Add to a group", inTelegram.addToGroup);
  const showSwitch =
    props.switched && (connected.enabled || !props.removalsOnly);
  return (
    <>
      {showSwitch ? (
        <ChannelSwitch
          provider="telegram"
          checked={connected.enabled}
          disabled={locked || telegram.busy}
          onChange={telegram.setEnabled}
        />
      ) : null}
      <div className="-mr-1.5 -ml-1 flex items-center">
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
            ...props.rename,
            {
              ...rowAction(Trash2, "Remove", () => setQuestion("asked")),
              destructive: true,
              asksRemoval: true,
              disabled: locked || telegram.removing,
            },
          ]}
          setButton={setMoreButton}
        />
      </div>
      <TelegramRemoveQuestion
        botName={props.botName}
        connected={connected}
        showSwitch={showSwitch}
        telegram={telegram}
        opener={moreButton}
        question={question}
        setQuestion={setQuestion}
      />
    </>
  );
}

function TelegramRemoveQuestion(props: {
  readonly botName: string;
  readonly connected: Connected;
  readonly showSwitch: boolean;
  readonly telegram: BotTelegram;
  readonly opener: HTMLElement | null;
  readonly question: "closed" | "asked" | "confirmed";
  readonly setQuestion: (next: "closed" | "asked" | "confirmed") => void;
}): ReactNode {
  const { connected, telegram, question, setQuestion } = props;
  // A queued Remove can outlast a switch change or a refresh of the row.
  const [confirmedText, setConfirmedText] = useState<string | null>(null);
  if (question === "asked" && confirmedText !== null) setConfirmedText(null);
  const description = confirmedText ?? removalText(connected, props.showSwitch);
  return (
    <ConfirmDestructiveDialog
      open={
        question === "asked" || (question === "confirmed" && telegram.removing)
      }
      onOpenChange={(open) => setQuestion(open ? "asked" : "closed")}
      title={`Remove Telegram from ${props.botName}?`}
      description={description}
      cascadeSummary={null}
      actionLabel="Remove"
      isPending={telegram.removing}
      dismissableWhilePending
      blockedReason={null}
      returnFocusTo={props.opener}
      onConfirm={() => {
        setConfirmedText(description);
        setQuestion("confirmed");
        telegram.remove();
      }}
    />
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
