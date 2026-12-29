import { ChannelDestination, useChannelOpening } from "./channel-destination";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Check, ChevronDown, ChevronRight, Copy, Plus, X } from "lucide-react";
import type {
  BotChannel,
  BotChannelProvider,
  SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import { JIRA_APP_COPY } from "@traycer/protocol/environment/connector-jira-app";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  BOT_CHANNELS_COPY,
  SLACK_REFUSAL_COPY,
} from "@/components/task-bots/bot-channels/bot-channels-copy";
import {
  emojiOfInput,
  isValidSelection,
  handleOfInput,
  isValidEmojiInput,
  isValidHandle,
  slackHandleFieldHints,
  type SlackChannelSelection,
} from "@/components/task-bots/bot-channels/slack-channel-model";
import { BotListeningPanel } from "@/components/task-bots/bot-channels/listening/bot-listening-panel";
import { useBotListening } from "@/components/task-bots/bot-channels/listening/use-bot-listening";
import {
  inChatService,
  chatMembershipUnread,
  offersNoChatService,
  type BotChannelsForm,
  type SlackChannelRow,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { BotEditorOverlay } from "../bot-editor-overlay";
import {
  jiraAppStands,
  offersJiraApp,
} from "@/hooks/bot-connectors/use-bot-jira-app";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useSlackAppArrivalRefresh } from "@/hooks/bot-connectors/use-bot-slack-app";
import { useRenamedBotMentionsQuery } from "@/hooks/bot-connectors/use-renamed-bot-mentions-query";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  ChannelRow,
  ChannelRowDetails,
  ChannelSwitch,
  ChannelTitle,
  TypedText,
  type ChannelRowMenu,
  type ChannelService,
} from "./channel-row";
import { MentionDetails, MentionPanel } from "./mention-panel";
import type { BotMentionsForm } from "./use-bot-mentions";
import {
  useBotLinearApp,
  type BotLinearApp,
} from "@/hooks/bot-connectors/use-bot-linear-app";
import { linearChannel } from "./use-linear-channel";
import type { MentionProvider, MentionService } from "./mention-model";
import { GitlabRow } from "./gitlab/gitlab-channel";
import { hasGitlabRow, isGitlabUnsettled } from "./gitlab/gitlab-channel-model";
import type { GitlabChannel } from "./gitlab/use-gitlab-channel";
import { ChannelSubmenu } from "./channel-submenu";
import { LocalBotServices, type LocalBotMove } from "../local-bot-services";
import { AddServices, type AddableService } from "./add-services";
import { DiscordServerDialog } from "./discord/discord-choice-dialog";
import { UnreadServiceRow } from "./unread-service-row";
import { DiscordChannel } from "./discord/discord-row";
import type { DiscordRows } from "./discord/use-discord-rows";
import { JiraAppChannel } from "./jira-app-channel";
import { ServiceRow, ServiceRowButton } from "./service-row";
import { SlackServiceRow } from "./slack-row";
import { TeamsAppChannel } from "./teams-app-channel";
import { addedTeams, teamsAppInTeams } from "./teams-row";
import { useTelegramChannel, type TelegramChannel } from "./telegram-channel";
import type { GithubInChannels } from "./github/use-github-channel";
import { useKeyboardStays } from "./use-keyboard-stays";
import { useAskedSlackAdd } from "./use-asked-slack-add";
import type { SlackRow } from "./use-slack-row";
import {
  teamsRowShown,
  useTeamsAppReach,
  useTeamsRow,
  type TeamsAppReach,
} from "./use-teams-row";
import {
  settleBotTeamsList,
  useBotSettingsDialogStore,
} from "../bot-settings-dialog-store";
import { SandboxRemovedLine } from "../sandbox-removed-line";
import { cn } from "@/lib/utils";

function isOutage(error: Error): boolean {
  return (
    !(error instanceof BotConnectorSettingsError) ||
    error.failure.kind === "unavailable"
  );
}

function LoadFailed(props: {
  readonly fetching: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <div className="flex items-center gap-2">
      <span className="text-ui-xs text-destructive">
        {BOT_CHANNELS_COPY.loadFailed}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={props.fetching}
        onClick={props.onRetry}
      >
        {BOT_CHANNELS_COPY.retry}
        {props.fetching ? (
          <AgentSpinningDots
            className="ml-1"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </div>
  );
}

/**
 * Leaving a text field, or Enter in it, is what sends its text. A field that
 * goes with its menu never hears the blur, so its text is sent then.
 */
function useCommitProps(commit: () => void) {
  const onGone = useEffectEvent(commit);
  useEffect(() => () => onGone(), []);
  return {
    onBlur: commit,
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
      event.preventDefault();
      commit();
    },
  };
}

function HandleField(props: {
  readonly text: string;
  readonly taken: boolean;
  readonly disabled: boolean;
  readonly descriptionId: string;
  readonly onChange: (text: string) => void;
}): ReactNode {
  const inputId = useId();
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? props.text;
  const taken = props.taken && typed === null;
  const { invalid, formatHint, showFormatHint } = slackHandleFieldHints({
    text,
    taken,
    disabled: props.disabled,
  });
  const handle = handleOfInput(text);
  const described = taken || showFormatHint ? props.descriptionId : undefined;
  const commitProps = useCommitProps(() => {
    if (typed === null || !isValidHandle(handle)) return;
    setTyped(null);
    props.onChange(typed);
  });
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId}>{BOT_CHANNELS_COPY.handle}</Label>
      <InputGroup>
        <InputGroupAddon align="inline-start">
          <InputGroupText>@</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={inputId}
          value={text}
          disabled={props.disabled}
          aria-invalid={invalid}
          aria-describedby={described}
          onChange={(event) => setTyped(event.target.value)}
          {...commitProps}
        />
      </InputGroup>
      {taken ? (
        <p id={props.descriptionId} className="text-ui-xs text-destructive">
          {SLACK_REFUSAL_COPY.handle_taken}
        </p>
      ) : null}
      {!taken && showFormatHint ? (
        <p
          id={props.descriptionId}
          className={
            handle.length === 0
              ? "text-ui-xs text-muted-foreground"
              : "text-ui-xs text-destructive"
          }
        >
          {formatHint}
        </p>
      ) : null}
    </div>
  );
}
function ChannelRules(props: {
  readonly row: SlackChannelRow;
  readonly label: string;
  readonly locked: boolean;
  readonly removeLocked: boolean;
  readonly onRemove: (() => void) | null;
  readonly onChange: (selection: SlackChannelSelection) => void;
}): ReactNode {
  const { row, locked } = props;
  // Picks that start on nothing yet, and an emoji still being typed.
  const [unfinished, setUnfinished] = useState<SlackChannelSelection | null>(
    null,
  );
  const selection = unfinished ?? row.selection;
  const pick = (next: SlackChannelSelection): void => {
    const finished = isValidSelection(next);
    setUnfinished(finished ? null : next);
    if (finished) props.onChange(next);
  };
  const commitProps = useCommitProps(() => {
    if (unfinished !== null) pick(unfinished);
  });
  const startsOnNothing =
    !selection.mention && !selection.everyMessage && !selection.emoji;
  return (
    <div className="flex flex-col gap-2">
      {props.onRemove !== null ? (
        <span className="text-ui-sm font-medium">Starts on</span>
      ) : null}
      <div
        className={cn(
          "flex",
          props.onRemove === null
            ? "flex-col gap-2"
            : "flex-wrap items-center gap-3",
        )}
      >
        <TriggerCheckbox
          label={BOT_CHANNELS_COPY.mention}
          checked={selection.mention}
          disabled={locked}
          onChange={(mention) => pick({ ...selection, mention })}
        />
        <TriggerCheckbox
          label={BOT_CHANNELS_COPY.everyMessage}
          checked={selection.everyMessage}
          disabled={locked}
          onChange={(everyMessage) => pick({ ...selection, everyMessage })}
        />
        <TriggerCheckbox
          label={BOT_CHANNELS_COPY.emoji}
          checked={selection.emoji}
          disabled={locked}
          onChange={(emoji) => pick({ ...selection, emoji })}
        />
      </div>
      {selection.emoji ? (
        <Input
          aria-label={BOT_CHANNELS_COPY.emoji}
          placeholder={BOT_CHANNELS_COPY.emojiPlaceholder}
          value={selection.emojiName}
          disabled={locked}
          aria-invalid={!isValidEmojiInput(selection.emojiName)}
          onChange={(event) =>
            setUnfinished({ ...selection, emojiName: event.target.value })
          }
          {...commitProps}
        />
      ) : null}
      {startsOnNothing ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          Pick at least one.
        </p>
      ) : null}
      {props.onRemove !== null ? (
        <Button
          type="button"
          variant="destructive-ghost"
          className="self-start"
          size="sm"
          disabled={props.removeLocked}
          onClick={props.onRemove}
        >
          Remove {props.label}
        </Button>
      ) : null}
    </div>
  );
}

function TriggerCheckbox(props: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}): ReactNode {
  const id = useId();
  return (
    <span className="flex items-center gap-1.5">
      <Checkbox
        id={id}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={(checked) => props.onChange(checked === true)}
      />
      <Label htmlFor={id}>{props.label}</Label>
    </span>
  );
}

function enabled(entry: BotChannel, form: BotChannelsForm): boolean {
  return (
    entry.state === "connected" &&
    (form.installs[entry.provider]?.enabled ?? entry.enabled)
  );
}

/** A channel as `#name`, or null where no name could be read: never its id. */
function slackChannelName(
  form: BotChannelsForm,
  row: SlackChannelRow,
): string | null {
  const label = form.options.data?.find(
    (option) => option.key === row.scopeKey,
  )?.label;
  return label === undefined ? null : `#${label}`;
}

/** The channel where it stands alone, as a row or a chip. */
function slackChannelItem(form: BotChannelsForm, row: SlackChannelRow): string {
  return slackChannelName(form, row) ?? "1 channel";
}

/** The channel inside a sentence or as a title. */
function slackChannelMention(
  form: BotChannelsForm,
  row: SlackChannelRow,
): string {
  return slackChannelName(form, row) ?? "a Slack channel";
}

function SlackGuidance({
  form,
}: {
  readonly form: BotChannelsForm;
}): ReactNode {
  const { slackRefusal, slackFallback } = form;
  if (slackRefusal === null || slackRefusal === "handle_taken") return null;
  if (slackFallback !== null)
    return (
      <p className="text-ui-xs text-muted-foreground">{slackFallback.reason}</p>
    );
  return (
    <p role="alert" className="text-ui-xs text-destructive">
      {SLACK_REFUSAL_COPY[slackRefusal]}
    </p>
  );
}

function SlackPicker(props: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  readonly removeLocked: boolean;
  readonly onRules: ((id: string) => void) | null;
}): ReactNode {
  const { form, locked } = props;
  const descriptionId = useId();
  const refusal = form.slackRefusal;
  const { onRules } = props;
  // Adding a channel turns Slack on, which needs a handle.
  const addLocked = locked || !isValidHandle(handleOfInput(form.handleText));
  const handleField = (
    <HandleField
      text={form.handleText}
      taken={refusal === "handle_taken"}
      disabled={locked}
      descriptionId={descriptionId}
      onChange={form.setHandleText}
    />
  );
  const handleControl = (
    <SlackHandle form={form} locked={locked} field={handleField} />
  );
  return (
    <>
      {onRules !== null ? handleControl : null}
      <SlackGuidance form={form} />
      {form.channelList === "outage" ? (
        <LoadFailed
          fetching={form.channelListFetching}
          onRetry={form.retryChannelList}
        />
      ) : null}
      {form.channelList === "pending" || form.options.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {form.options.isError ? (
        <LoadFailed
          fetching={form.options.isFetching}
          onRetry={() => void form.options.refetch()}
        />
      ) : null}
      {form.channelList === "ready" && onRules === null ? (
        <DesktopSlackRows
          form={form}
          locked={locked}
          addLocked={addLocked}
          removeLocked={props.removeLocked}
        />
      ) : null}
      {onRules === null ? handleControl : null}
      {form.channelList === "ready" && onRules !== null ? (
        <>
          {form.rows.length > 0 ? (
            <span className="text-ui-xs font-medium text-muted-foreground">
              Channels
            </span>
          ) : null}
          {form.rows.map((row) => {
            const label = slackChannelItem(form, row);
            const selection = row.selection;
            const rules = [
              selection.mention ? "Mention" : null,
              selection.everyMessage ? "Every message" : null,
              selection.emoji ? "Emoji" : null,
            ].filter(Boolean);
            return (
              <Button
                type="button"
                key={row.id}
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                aria-label={label}
                onClick={() => onRules(row.id)}
              >
                <span className="min-w-0 truncate">{label}</span>
                <span className="ml-auto min-w-0 truncate text-ui-xs text-muted-foreground">
                  {rules.join(" · ")}
                </span>
                <ChevronRight aria-hidden />
              </Button>
            );
          })}
          <SlackChoices form={form} locked={addLocked} />
        </>
      ) : null}
    </>
  );
}

function ChannelSheet(props: {
  readonly anchor: HTMLElement | null;
  readonly entry: BotChannel;
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  /** Removing outlives the bot's sandbox, which locks everything else. */
  readonly removeLocked: boolean;
  readonly close: () => void;
}): ReactNode {
  const { entry, form, locked, removeLocked, close } = props;
  const phone = useBotEditorSheet();
  const [rules, setRules] = useState<string | null>(null);
  const row =
    phone && entry.provider === "slack"
      ? form.rows.find((item) => item.id === rules)
      : undefined;
  const back = (): void => {
    if (row === undefined) close();
    else setRules(null);
  };
  const body = channelDetails({
    entry,
    form,
    locked,
    removeLocked,
    row,
    onRules: phone ? setRules : null,
    back,
  });
  if (body === null) return null;
  if (!phone) {
    if (props.anchor === null) return null;
    return (
      <ChannelSubmenu
        anchor={props.anchor}
        name={connectorProviderLabel(entry.provider)}
        title={<ChannelTitle provider={entry.provider} />}
        onClose={close}
        footer={null}
      >
        {body}
      </ChannelSubmenu>
    );
  }
  return (
    <BotEditorOverlay
      title={
        row === undefined ? (
          <ChannelTitle provider={entry.provider} />
        ) : (
          (slackChannelName(form, row) ?? "A Slack channel")
        )
      }
      onClose={back}
    >
      <div className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto">
        {body}
      </div>
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={back}>
          Done
        </Button>
      </div>
    </BotEditorOverlay>
  );
}

interface ChannelSectionProps {
  /** The bot's own computer. */
  readonly hostId: string;
  /** The bot's own app in Slack. */
  readonly slack: SlackRow;
  readonly github: GithubInChannels;
  readonly gitlab: GitlabChannel;
  /** The bot in its Discord servers. */
  readonly discord: DiscordRows;
  readonly mentions: BotMentionsForm;
  readonly profile?: string;
  readonly sandboxRemoved?: boolean;
  /** Whether the bot's computer is known to take connectors. */
  readonly takesConnectors: boolean;
  readonly localMove?: LocalBotMove | null;
  readonly form: BotChannelsForm;
  readonly disabled: boolean;
  /** Opens the bot's name, for a service that can't take the one it has. */
  readonly onRename: () => void;
  readonly onConnect: (
    provider: BotChannelProvider | MentionProvider,
    success: () => void,
  ) => void;
}

/** The channels read while it has no usable answer. */
function ChannelsReadStatus(props: {
  readonly channels: BotChannelsForm["channels"];
}): ReactNode {
  const { channels } = props;
  if (channels.isError)
    return isOutage(channels.error) ? (
      <LoadFailed
        fetching={channels.isFetching}
        onRetry={() => void channels.refetch()}
      />
    ) : null;
  return channels.isFetching ? (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  ) : null;
}

function jiraAppOutage({ query }: BotChannelsForm["jiraApp"]): boolean {
  return query.data === undefined && query.isError && isOutage(query.error);
}

/** Stands beside the shared connection's switch. */
function OwnNameButton(props: {
  readonly jiraApp: BotChannelsForm["jiraApp"];
}): ReactNode {
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      className="relative"
      onClick={props.jiraApp.connect}
    >
      {JIRA_APP_COPY.ownName}
    </Button>
  );
}

function jiraUnreadRow(
  jiraApp: BotChannelsForm["jiraApp"],
  service: MentionService | undefined,
  fallback: () => ListedService | AddableService | null,
): ListedService | AddableService | null {
  const { query } = jiraApp;
  if (query.isError) {
    if (!isOutage(query.error)) return fallback();
    return {
      provider: "jira",
      row: (
        <ServiceRow
          provider="jira"
          status={{ text: BOT_CHANNELS_COPY.loadFailed, tone: "failed" }}
          menu={null}
        >
          <ServiceRowButton
            quiet={false}
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {BOT_CHANNELS_COPY.retry}
          </ServiceRowButton>
        </ServiceRow>
      ),
    };
  }
  if (service === undefined) return null;
  return {
    provider: "jira",
    row: (
      <ServiceRow
        provider="jira"
        status={{ text: "Loading", tone: "waiting" }}
        menu={null}
      >
        {null}
      </ServiceRow>
    ),
  };
}

/** Whether the section has something to draw besides the channels read. */
function drawsOtherChats(
  { form, discord, gitlab, mentions, localMove }: ChannelSectionProps,
  mentionsUnread: boolean,
  linear: BotLinearApp,
  telegram: TelegramChannel,
): boolean {
  return (
    Boolean(localMove) ||
    telegramDraws(telegram) ||
    offersLinear(linear) ||
    discord.read.kind === "answered" ||
    discord.read.kind === "failed" ||
    gitlab.view.kind !== "none" ||
    ["github", "linear", "jira", "teams"].some(mentions.unread) ||
    mentions.services.length > 0 ||
    mentions.unavailable ||
    mentionsUnread ||
    mentions.pending ||
    offersJiraApp(form.jiraApp) ||
    jiraAppOutage(form.jiraApp)
  );
}

function offersLinear({ query }: BotLinearApp): boolean {
  return (
    query.isError ||
    (query.data !== undefined && query.data.state !== "unavailable")
  );
}

export function BotChannelsSection(props: ChannelSectionProps): ReactNode {
  const { form, mentions } = props;
  const { channels } = form;
  useRenamedBotMentionsQuery(
    form.bot,
    mentions.installed.some((service) => service.naming),
    !props.disabled && mentions.installed.length > 0 && !mentions.pending,
  );
  const { sandboxRemoved } = channelLocks(props);
  const linearApp = useBotLinearApp(form.bot, form.editsBot);
  const telegram = useTelegramChannel({
    bot: form.bot,
    botName: props.profile ?? "",
    canEdit: form.canEdit,
    locked: props.disabled,
    removalsOnly: sandboxRemoved,
    takesConnectors: props.takesConnectors,
    leave: (then) =>
      mentions.leave(() => {
        form.setPanel(null);
        then();
      }),
  });
  const reach = useTeamsAppReach(form.teamsApp);
  const opening = useChannelOpening({ ...props, linearApp, reach }, telegram);
  // Slack draws from the channels read, and the rest from reads of their own:
  // none hides another by failing.
  const chats = channels.isSuccess
    ? channels.data.channels.filter(
        ({ provider }) =>
          !serviceUnread(channels.data, provider) &&
          (provider !== "teams" || !mentions.unread(provider)),
      )
    : null;
  const mentionsUnread =
    mentions.failed && !mentionsRefused(form, mentions, sandboxRemoved);
  // A bot's own Teams app keeps its row through a reload that fails: what the
  // server said of this person still stands.
  const keepsTeams = form.teamsApp.own && channels.data !== undefined;
  if (
    !drawsOtherChats(props, mentionsUnread, linearApp, telegram) &&
    !keepsTeams &&
    (chats === null || offersNoChatService(form))
  )
    return (
      <div className="flex min-w-0 flex-col gap-3 empty:hidden">
        {props.sandboxRemoved === true ? <SandboxRemovedLine /> : null}
        {chats === null ? (
          <ChannelsReadStatus channels={channels} />
        ) : (
          <UnavailableChannels form={form} disabled={props.disabled} />
        )}
      </div>
    );
  return (
    <ChannelDestination value={opening}>
      <ChannelList
        {...props}
        linearApp={linearApp}
        telegram={telegram}
        reach={reach}
        mentionsUnread={mentionsUnread}
        channels={chats ?? []}
        chatsRead={chats !== null}
      />
    </ChannelDestination>
  );
}

function telegramDraws({ row, tile, unread }: TelegramChannel): boolean {
  return row !== null || tile !== null || unread !== null;
}

/**
 * Whether the mentions read is turned down because it only answers for a bot
 * with a computer, and to somebody who may change it. The channels read says
 * whether this person may, so not found is no failure until it has.
 */
function mentionsRefused(
  form: BotChannelsForm,
  mentions: BotMentionsForm,
  sandboxRemoved: boolean,
): boolean {
  if (mentions.refusal !== "not_found") return mentions.refusal !== null;
  return sandboxRemoved || !form.canEdit || form.channels.isPending;
}

function MentionStatus({
  mentions,
  unread,
  locked,
  sandboxRemoved,
}: {
  mentions: BotMentionsForm;
  unread: boolean;
  locked: boolean;
  sandboxRemoved: boolean;
}) {
  return (
    <>
      {sandboxRemoved ? <SandboxRemovedLine /> : null}
      {unread ? (
        <LoadFailed fetching={mentions.pending} onRetry={mentions.retry} />
      ) : null}
      {mentions.pending && mentions.services.length === 0 ? (
        <span role="status" className="text-ui-xs text-muted-foreground">
          Loading mentions…
        </span>
      ) : null}
      {mentions.unavailable && !mentions.pending && !mentions.failed ? (
        <div className="flex items-center gap-2 text-ui-xs">
          Mention changes unavailable
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={locked}
            onClick={mentions.discard}
          >
            Discard changes
          </Button>
        </div>
      ) : null}
    </>
  );
}

/** A removed sandbox locks every edit except removing a connection. */
function channelLocks(props: ChannelSectionProps) {
  const sandboxRemoved = props.sandboxRemoved === true;
  const addLocked = !props.form.canEdit || props.disabled;
  const removeLocked = addLocked || !props.mentions.canEdit;
  return {
    sandboxRemoved,
    /**
     * Holds a tile that writes nothing: it opens the Connectors page, or says
     * who can connect the service to somebody who can't.
     */
    connectLocked: !props.form.editsBot || props.disabled,
    removeLocked,
    locked: removeLocked || sandboxRemoved,
    // The row of a bot's own app offers nobody what they may not change.
    ownAppLocked: props.disabled || sandboxRemoved,
  };
}
/** After its sandbox is gone, a bot's app can only be removed. */
function ownSlackShown(
  { slackApp }: BotChannelsForm,
  sandboxRemoved: boolean,
): boolean {
  if (!slackApp.own || !sandboxRemoved) return slackApp.own;
  const { data } = slackApp.query;
  return data === undefined || "installKey" in data;
}

interface ListedService {
  readonly provider: ChannelService;
  readonly row: ReactNode;
}

function beforeMenuPress(
  menu: ChannelRowMenu | null,
  before: () => void,
): ChannelRowMenu | null {
  return menu === null
    ? null
    : {
        ...menu,
        onPress: () => {
          before();
          menu.onPress();
        },
      };
}

/** One service's listening panel is open at a time. */
function useChatListening(args: {
  readonly makerMissing: boolean;
  readonly form: BotChannelsForm;
  readonly mentions: BotMentionsForm;
  readonly disabled: boolean;
  readonly locked: boolean;
}) {
  const { form, mentions, disabled, locked } = args;
  const slackState = form.slackApp.query.data?.state;
  const slack = useBotListening({
    bot: form.bot,
    provider: "slack",
    installKey: null,
    mentionsOnly: false,
    first: true,
    connected: slackState === undefined ? null : slackState === "connected",
    teams: null,
    disabled,
    locked,
    leaveOthers: (then) =>
      mentions.leave(() => {
        form.setPanel(null);
        then();
      }),
  });
  const teamsApp = form.teamsApp.query.data?.teamsApp;
  const teams = useBotListening({
    bot: form.bot,
    provider: "teams",
    installKey: null,
    mentionsOnly: false,
    first: true,
    // Listing channels needs a bot token, which the missing maker cannot issue.
    connected:
      !args.makerMissing && teamsAppInTeams(teamsApp, form.teamsApp.pending),
    teams: teamsApp?.state === "connected" ? addedTeams(teamsApp).length : null,
    disabled,
    locked,
    leaveOthers: (then) =>
      mentions.leave(() => {
        form.setPanel(null);
        slack.close();
        then();
      }),
  });
  const jiraState = form.jiraApp.query.data?.state;
  const jira = useBotListening({
    bot: form.bot,
    provider: "jira",
    installKey: null,
    mentionsOnly: false,
    first: true,
    connected: jiraState === undefined ? null : jiraState === "connected",
    teams: null,
    disabled,
    locked,
    leaveOthers: (then) =>
      mentions.leave(() => {
        form.setPanel(null);
        slack.close();
        teams.close();
        then();
      }),
  });
  return {
    slack,
    teams,
    jira,
    close: () => {
      slack.close();
      teams.close();
      jira.close();
    },
    panels: [slack.panel, teams.panel, jira.panel].filter(
      (panel) => panel !== null,
    ),
  };
}

type ChannelListProps = ChannelSectionProps & {
  readonly linearApp: BotLinearApp;
  readonly reach: TeamsAppReach;
  readonly telegram: TelegramChannel;
  /** The mentions read failed, and may answer when it is tried again. */
  readonly mentionsUnread: boolean;
  readonly channels: readonly BotChannel[];
  /** The channels read has a usable answer; without one the rest still draws. */
  readonly chatsRead: boolean;
};

/** Whether the bot is in any chat service, by an account of its own or not. */
function inAnyChat(
  { form, channels, mentions, telegram, discord }: ChannelListProps,
  ownApps: ReadonlyArray<ListedService | AddableService>,
): boolean | null {
  const connected =
    telegram.connected ||
    discord.rows.length > 0 ||
    ownApps.some((app) => "row" in app) ||
    inChatService(channels, mentions);
  if (connected) return true;
  return chatMembershipUnread(form, mentions) ? null : false;
}

function unreadChats({ form, mentions, slack }: ChannelListProps) {
  const slackMissing = serviceUnread(form.channels.data, "slack");
  const slackUnread =
    form.slackApp.app?.state !== "connected" &&
    ((form.slackApp.own && slack.statusUnread) ||
      (slackMissing &&
        (!form.slackApp.own ||
          slack.state === null ||
          slack.state.buttons.some(
            ({ press }) =>
              press === "add" ||
              press === "finish" ||
              press === "connect_again",
          ) ||
          form.slackApp.query.isError)));
  const teamsUnread =
    mentions.unread("teams") ||
    (serviceUnread(form.channels.data, "teams") &&
      !mentions.services.some(({ provider }) => provider === "teams"));
  return { slackUnread, teamsUnread };
}

function servicesToAdd(
  { localMove, gitlab }: ChannelListProps,
  services: readonly (ListedService | AddableService)[],
): AddableService[] {
  if (localMove || isGitlabUnsettled(gitlab.view)) return [];
  return services.filter((service) => "onPress" in service);
}

function ChannelList(props: ChannelListProps): ReactNode {
  const { form, slack, github, discord, gitlab, telegram } = props;
  const { channels, mentions, chatsRead, mentionsUnread } = props;
  const { panel } = form;
  const botName = props.profile ?? "";
  useSlackAppArrivalRefresh(form.slackApp);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const section = useRef<HTMLElement>(null);
  const keyboard = useKeyboardStays(section);
  const { sandboxRemoved, connectLocked, removeLocked, locked, ownAppLocked } =
    channelLocks(props);
  // A press here waits for a running name check, or leaves it to finish.
  const mentionRowLocked = locked || mentions.pending;
  const mentionProps = {
    bot: form.bot,
    profile: botName,
    locked: mentionRowLocked || mentions.names.pending,
    form: mentions,
  };
  const { reach } = props;
  const chatListening = useChatListening({
    makerMissing: reach.makerMissing,
    form,
    mentions,
    disabled: props.disabled,
    locked,
  });
  const listsTeams = useBotSettingsDialogStore(
    (state) => state.target?.pickTeams === true,
  );
  useEffect(() => {
    if (listsTeams) settleBotTeamsList();
  }, [listsTeams]);
  const teams = useTeamsRow({
    reach,
    teamsApp: form.teamsApp,
    nameEditorDisabled: props.disabled,
    bot: form.bot,
    named: form.named,
    // Nothing is offered or sent until the server has said this person may.
    canEdit: form.canEdit && form.channels.data !== undefined,
    removalsOnly: sandboxRemoved,
    everythingIn: chatListening.teams.everythingIn,
    openedPanel: listsTeams ? "add" : null,
    onOpenPanel: () =>
      mentions.leave(() => {
        form.setPanel(null);
        chatListening.close();
      }),
    onPick: null,
    onRename: props.onRename,
  });
  const linear = linearChannel({
    app: props.linearApp,
    bot: form.bot,
    botName,
    mentions,
    disabled: props.disabled,
    sandboxRemoved,
    leaveOthers: (then) =>
      mentions.leave(() => {
        form.setPanel(null);
        chatListening.close();
        teams.closePanel();
        then();
      }),
    onConnect: () =>
      props.onConnect("linear", () => void props.linearApp.query.refetch()),
  });
  function setPanel(next: BotChannelProvider | null) {
    mentions.leave(() => {
      chatListening.close();
      // A panel that only closes leaves the list of teams as it is.
      if (next !== null) teams.closePanel();
      form.setPanel(next);
    });
  }
  /** What a Discord row closes before it opens its own panel. */
  const leaveOthers = (then: () => void): void =>
    mentions.leave(() => {
      form.setPanel(null);
      chatListening.close();
      teams.closePanel();
      then();
    });
  function chatMenu(provider: BotChannelProvider): ChannelRowMenu {
    const expanded = panel === provider;
    return {
      expanded,
      disabled: props.disabled || slackBlocked(form, provider),
      setAnchor,
      onPress: () => setPanel(expanded ? null : provider),
    };
  }
  function addable(
    provider: AddableService["provider"],
    disabled: boolean,
    onPress: () => void,
  ): AddableService | null {
    return sandboxRemoved ? null : { provider, disabled, onPress };
  }
  function unreadRow(provider: ChannelService): ListedService {
    const fromChannels = serviceUnread(form.channels.data, provider);
    const status = provider === "slack" && slack.statusUnread;
    const retryApp =
      provider === "slack" ? form.slackApp.query : form.jiraApp.query;
    const appFailed =
      (provider === "slack" || provider === "jira") && retryApp.isError;
    return {
      provider,
      row: (
        <UnreadServiceRow
          provider={provider}
          fetching={
            mentions.pending ||
            form.channels.isFetching ||
            (status && slack.statusFetching) ||
            (appFailed && retryApp.isFetching)
          }
          onRetry={() => {
            if (fromChannels) void form.channels.refetch();
            if (status) slack.retryStatus();
            if (appFailed) void retryApp.refetch();
            mentions.retryService(provider);
          }}
        />
      ),
    };
  }
  function chatRow(entry: BotChannel): ListedService | AddableService | null {
    const { provider } = entry;
    // Until the two reads agree, the mentions' row is the only one.
    if (mentions.services.some((service) => service.provider === provider))
      return null;
    // Drawn from a read of its own.
    if (provider === "telegram") return null;
    if (sandboxRemoved && entry.state === "connected" && !entry.enabled)
      return null;
    if (entry.state === "connected" && provider === "slack")
      return {
        provider,
        row: (
          <ChannelRow provider={provider} menu={chatMenu(provider)}>
            <SlackRowControls
              entry={entry}
              form={form}
              locked={removeLocked}
              openMenu={() => setPanel(provider)}
            />
          </ChannelRow>
        ),
      };
    // Discord and Teams are answered with the mentions once connected.
    if (
      entry.state === "connected" ||
      (provider !== "slack" && !mentions.answersChats)
    )
      return null;
    return addable(provider, connectLocked, () =>
      props.onConnect(provider, mentions.retry),
    );
  }
  function githubEntry(): ListedService | AddableService | null {
    const { row, add } = github;
    if (row !== null) return { provider: "github", row };
    if (add === null) return null;
    return addable("github", props.disabled || add.held, add.press);
  }
  function mentionRow(
    service: MentionService,
    /** Stands beside its switch. */
    offer: ReactNode,
  ): ListedService | AddableService | null {
    const { provider, choice } = service;
    if (provider === "linear") return null;
    if (provider === "github") return githubEntry();
    // A bot that answers through the app all bots share keeps this row. The
    // shared app isn't offered to any other bot.
    if (provider === "teams" && form.teamsApp.own && !service.answers)
      return null;
    if (choice === null)
      return addable(provider, connectLocked || mentions.pending, () =>
        props.onConnect(provider, mentions.retry),
      );
    if (sandboxRemoved && !service.answers) return null;
    const on = choice.state !== "removed";
    const expanded = mentions.active === service;
    return {
      provider,
      row: (
        <ChannelRow
          provider={provider}
          menu={
            on && mentions.canEdit
              ? {
                  expanded,
                  disabled: props.disabled,
                  setAnchor,
                  onPress: () =>
                    mentions.leave(() => {
                      form.setPanel(null);
                      chatListening.close();
                      teams.closePanel();
                      if (!expanded) mentions.show(service);
                    }),
                }
              : null
          }
        >
          {on ? (
            <ChannelRowDetails>
              <MentionDetails {...mentionProps} service={service} />
            </ChannelRowDetails>
          ) : null}
          {offer}
          <ChannelSwitch
            provider={provider}
            checked={on}
            disabled={
              removeLocked || mentions.pending || mentions.names.opening
            }
            onChange={(next) => mentions.toggle(service, next)}
          />
        </ChannelRow>
      ),
    };
  }
  function ownSlack(): ListedService | AddableService | null {
    if (!chatsRead || !ownSlackShown(form, sandboxRemoved)) return null;
    if (slackUnread) return null;
    if (slack.state === null)
      return addable("slack", ownAppLocked || slack.busy || !slack.canAdd, () =>
        slack.press("add"),
      );
    return {
      provider: "slack",
      row: (
        <SlackServiceRow
          bot={form.bot}
          connected={
            form.slackApp.query.data?.state === "connected"
              ? form.slackApp.query.data
              : null
          }
          slack={slack}
          state={slack.state}
          locked={ownAppLocked}
          removeLocked={props.disabled}
          menu={beforeMenuPress(chatListening.slack.menu, () => {
            chatListening.teams.close();
            chatListening.jira.close();
            teams.closePanel();
          })}
        />
      ),
    };
  }
  /**
   * The shared connection's row. A bot in Jira by its own name has one row
   * there, so it draws none.
   */
  function sharedJiraRow(
    service: MentionService | undefined,
    offer: ReactNode,
  ): ReactNode {
    if (form.jiraApp.query.data?.state === "connected") return null;
    if (mentions.unread("jira")) return unreadRow("jira").row;
    if (!service?.answers) return null;
    const shared = mentionRow(service, offer);
    return shared !== null && "row" in shared ? shared.row : null;
  }
  /** Its own name in Jira, and today's connection until that has succeeded. */
  function jiraRow(): ListedService | AddableService | null {
    const { jiraApp } = form;
    const service = mentions.services.find((item) => item.provider === "jira");
    const { data } = jiraApp.query;
    if (mentions.unread("jira") && !jiraAppStands(jiraApp))
      return unreadRow("jira");
    if (data === undefined)
      return jiraUnreadRow(jiraApp, service, () =>
        service === undefined ? null : mentionRow(service, null),
      );
    if (data.state === "unavailable")
      return service === undefined ? null : mentionRow(service, null);
    const answers = service?.answers === true;
    const stands = sandboxRemoved
      ? "installKey" in data
      : jiraAppStands(jiraApp) || !(form.canEdit || answers);
    if (!stands && !answers) return addable("jira", locked, jiraApp.connect);
    const offer = stands || locked ? null : <OwnNameButton jiraApp={jiraApp} />;
    const shared = sharedJiraRow(service, offer);
    return {
      provider: "jira",
      row: (
        <>
          {shared}
          {stands ? (
            <JiraAppChannel
              hostId={props.hostId}
              jiraApp={jiraApp}
              may={{ add: !locked, remove: !removeLocked }}
              menu={beforeMenuPress(chatListening.jira.menu, teams.closePanel)}
            />
          ) : null}
        </>
      ),
    };
  }
  const { slackUnread, teamsUnread } = unreadChats(props);
  useAskedSlackAdd(slack, form, chatsRead && !locked);
  function onGitlab(): ListedService | AddableService | null {
    const { view, add } = gitlab;
    if (view.kind === "tile")
      return addable("gitlab", add === null, () => add?.());
    if (!hasGitlabRow(view)) return null;
    return {
      provider: "gitlab",
      row: <GitlabRow channel={gitlab} name={botName} />,
    };
  }
  function ownDiscord(): ListedService | AddableService | null {
    const { read, rows, tile } = discord;
    if (read.kind === "failed")
      return {
        provider: "discord",
        row: (
          <UnreadServiceRow
            provider="discord"
            fetching={read.fetching}
            onRetry={read.retry}
          />
        ),
      };
    if (read.kind !== "answered") return null;
    if (rows.length === 0)
      return addable("discord", locked || tile.busy, tile.onPress);
    return {
      provider: "discord",
      row: rows.map((row) => (
        <DiscordChannel
          key={row.id}
          bot={form.bot}
          row={row}
          botName={botName}
          disabled={props.disabled}
          locked={locked}
          removeLocked={removeLocked || discord.reading}
          leaveOthers={leaveOthers}
        />
      )),
    };
  }
  // The two older reads know only one Discord server, and none of its states.
  const older = ({ provider }: Pick<ListedService, "provider">): boolean =>
    provider !== "discord" || discord.read.kind === "absent";
  function ownTeams(): ListedService | AddableService | null {
    if (form.channels.data === undefined || !form.teamsApp.own) return null;
    if (!teamsRowShown(teams) && teamsUnread) return null;
    if (!teamsRowShown(teams))
      return teams.add === null
        ? null
        : addable("teams", ownAppLocked || !teams.canAdd, teams.add);
    return {
      provider: "teams",
      row: (
        <TeamsAppChannel
          teams={teams}
          botName={form.named.name}
          menu={beforeMenuPress(chatListening.teams.menu, () => {
            chatListening.jira.close();
            teams.closePanel();
          })}
          canEdit={form.canEdit}
          disabled={props.disabled}
        />
      ),
    };
  }
  const ownApps = [ownSlack(), ownTeams()].filter((app) => app !== null);
  function failedRows() {
    return [
      slackUnread ? unreadRow("slack") : null,
      teamsUnread &&
      (mentions.unread("teams") ||
        !ownApps.some((app) => app.provider === "teams"))
        ? unreadRow("teams")
        : null,
      mentions.unread("github") ? unreadRow("github") : null,
    ];
  }
  const others = [
    telegram.row === null
      ? telegram.tile
      : { provider: "telegram" as const, row: telegram.row },
    ownDiscord(),
    ...failedRows(),
    ...channels
      .filter(older)
      .filter(({ provider }) => provider !== "teams" || !form.teamsApp.own)
      .map(chatRow),
    ...mentions.services
      .filter(older)
      .map((service) =>
        service.provider === "jira" ? null : mentionRow(service, null),
      ),
    linear,
    jiraRow(),
    onGitlab(),
  ].filter((service) => service !== null);
  const services = [...ownApps, ...others];
  // A bot can have its own app in a service beside the one all bots share.
  const rows = [
    ...ownApps.map((app) => ({ ...app, key: `${app.provider}-app` })),
    ...others.map((service) => ({ ...service, key: service.provider })),
  ]
    .filter((service) => "row" in service)
    .sort((left, right) => placeOf(left.provider) - placeOf(right.provider));
  const active = channels.find((entry) => entry.provider === panel);
  return (
    <section
      ref={section}
      {...keyboard}
      aria-label={BOT_CHANNELS_COPY.section}
      className="flex min-w-0 flex-col gap-3"
    >
      <UnavailableChannels form={form} disabled={props.disabled} />
      {chatsRead ? null : <ChannelsReadStatus channels={form.channels} />}
      <MentionStatus
        mentions={mentions}
        unread={mentionsUnread}
        locked={removeLocked}
        sandboxRemoved={sandboxRemoved}
      />
      {/* While the mentions failed too, their Retry reads Telegram again. */}
      {telegram.unread === null || mentionsUnread ? null : (
        <LoadFailed
          fetching={telegram.unread.fetching}
          onRetry={telegram.unread.retry}
        />
      )}
      <AddServices
        services={servicesToAdd(props, services)}
        inChatService={inAnyChat(props, ownApps)}
      >
        {rows.map(({ key, row }) => (
          <Fragment key={key}>{row}</Fragment>
        ))}
      </AddServices>
      {props.localMove ? (
        <LocalBotServices
          {...props.localMove}
          tab="channels"
          listed={new Set(rows.map(({ provider }) => provider))}
        />
      ) : null}
      {mentions.active ? (
        <MentionPanel
          {...mentionProps}
          key={mentions.active.identity}
          removeLocked={
            removeLocked || mentions.pending || mentions.names.pending
          }
          service={mentions.active}
          anchor={anchor}
          title={<ChannelTitle provider={mentions.active.provider} />}
        />
      ) : null}
      {chatListening.panels.map((listeningPanel) => (
        <BotListeningPanel key={listeningPanel.provider} {...listeningPanel} />
      ))}
      <DiscordServerDialog {...discord.picker} locked={locked} />
      {active === undefined ? null : (
        <ChannelSheet
          key={active.provider}
          anchor={anchor}
          entry={active}
          form={form}
          locked={locked}
          removeLocked={removeLocked}
          close={() => setPanel(null)}
        />
      )}
    </section>
  );
}

/** Chat services first, then code and issues. */
const SERVICE_ORDER: readonly ListedService["provider"][] = [
  "slack",
  "discord",
  "teams",
  "telegram",
  "github",
  "gitlab",
  "linear",
  "jira",
];
function placeOf(provider: ListedService["provider"]): number {
  return SERVICE_ORDER.indexOf(provider);
}

/** A bot on a Slack handle: the handle, its channels and the switch. */
function SlackRowControls(props: {
  readonly entry: SlackConnectedChannel;
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  readonly openMenu: () => void;
}): ReactNode {
  const { entry, form } = props;
  const { provider, installKey } = entry;
  const on = enabled(entry, form);
  const handle = handleOfInput(form.handleText);
  // A refused handle stays in the menu's field; the bot has the stored one.
  const shown = form.slackRefusal === null ? handle : (entry.handle ?? "");
  // What turning it on would start is in the channel rules.
  const rulesMissing = !on && form.channelList !== "ready";
  return (
    <>
      {on ? (
        <ChannelRowDetails>
          {shown === "" ? null : (
            <TypedText text={form.slackFallback?.address ?? `@${shown}`} />
          )}
          {form.rows.map((row) => (
            <span
              key={row.id}
              className="max-w-full truncate rounded-md bg-foreground/6 px-2 py-1 text-ui-xs text-muted-foreground"
            >
              {slackChannelItem(form, row)}
            </span>
          ))}
        </ChannelRowDetails>
      ) : null}
      <ChannelSwitch
        provider={provider}
        checked={on}
        disabled={props.locked || rulesMissing || slackBlocked(form, provider)}
        onChange={(next) => {
          // Slack needs a handle it takes, and the menu holds the field and
          // the reason Slack refused it.
          const usable = isValidHandle(handle);
          if (next && (!usable || form.slackRefusal !== null)) props.openMenu();
          if (next && !usable) return;
          form.setInstall(
            entry,
            next
              ? { provider, installKey, enabled: true, handle }
              : { provider, installKey, enabled: false, handle: null },
          );
        }}
      />
    </>
  );
}

function SlackChoices({
  form,
  locked,
  onAdded,
}: {
  readonly onAdded?: () => void;
  readonly form: BotChannelsForm;
  readonly locked: boolean;
}): ReactNode {
  const [filter, setFilter] = useState("");
  const bound = new Set(form.rows.map((row) => row.scopeKey));
  const choices = (form.options.data ?? []).filter(
    (option) => !bound.has(option.key),
  );
  return (
    <>
      {choices.length > 0 ? (
        <>
          {onAdded === undefined ? (
            <span className="text-ui-xs font-medium text-muted-foreground">
              Add a channel
            </span>
          ) : null}
          {choices.length > 8 ? (
            <Input
              aria-label="Search channels"
              placeholder="Search channels"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          ) : null}
          <div
            className={cn(
              "flex gap-2",
              onAdded === undefined ? "flex-wrap" : "flex-col",
            )}
          >
            {choices
              .filter(
                (option) =>
                  choices.length <= 8 ||
                  option.label
                    .toLowerCase()
                    .includes(filter.trim().toLowerCase()),
              )
              .map((option) => (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  key={option.key}
                  className={cn(
                    "max-w-full",
                    onAdded !== undefined && "justify-start",
                  )}
                  disabled={locked}
                  onClick={() => {
                    form.addChannel(option.key);
                    onAdded?.();
                  }}
                >
                  {onAdded === undefined ? <Plus aria-hidden /> : null}
                  <span className="truncate">#{option.label}</span>
                </Button>
              ))}
          </div>
        </>
      ) : null}
    </>
  );
}

function slackBlocked(
  form: BotChannelsForm,
  provider: BotChannelProvider,
): boolean {
  return provider === "slack" && form.unavailable.includes(provider);
}

function UnavailableChannels({
  form,
  disabled,
}: {
  readonly form: BotChannelsForm;
  readonly disabled: boolean;
}): ReactNode {
  if (form.unavailable.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span role="alert" className="text-ui-xs text-muted-foreground">
        {form.unavailable
          .map((provider) => connectorProviderLabel(provider))
          .join(", ")}{" "}
        · Connection changed
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={disabled || !form.canEdit}
        onClick={form.discardUnavailable}
      >
        Discard unavailable edits
      </Button>
    </div>
  );
}

function DesktopSlackRows({
  form,
  locked,
  addLocked,
  removeLocked,
}: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  readonly addLocked: boolean;
  readonly removeLocked: boolean;
}): ReactNode {
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {form.rows.length > 0 ? (
        <div className="divide-y rounded-lg border">
          {form.rows.map((row) => (
            <DesktopSlackRow
              key={row.id}
              row={row}
              form={form}
              locked={locked}
              removeLocked={removeLocked}
            />
          ))}
        </div>
      ) : null}
      <Popover open={adding} onOpenChange={setAdding}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            disabled={
              addLocked ||
              !form.options.data?.some(
                (option) =>
                  !form.rows.some((row) => row.scopeKey === option.key),
              )
            }
          >
            <Plus aria-hidden /> Add channel
          </Button>
        </PopoverTrigger>
        <PopoverContent
          aria-label="Add channel"
          align="start"
          className="w-fit max-w-[min(18rem,90dvw)] max-h-[min(11.75rem,var(--radix-popover-content-available-height))]"
        >
          <SlackChoices
            form={form}
            locked={addLocked}
            onAdded={() => setAdding(false)}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function DesktopSlackRow({
  form,
  row,
  locked,
  removeLocked,
}: {
  readonly form: BotChannelsForm;
  readonly row: SlackChannelRow;
  readonly locked: boolean;
  readonly removeLocked: boolean;
}): ReactNode {
  const { selection } = row;
  const mention = slackChannelMention(form, row);
  const emoji = emojiOfInput(selection.emojiName);
  const emojiLabel = emoji ? `:${emoji}:` : "Emoji";
  const summary =
    [
      selection.mention ? "Mention" : null,
      selection.everyMessage ? "Every message" : null,
      selection.emoji ? emojiLabel : null,
    ]
      .filter(Boolean)
      .join(", ") || "Select";
  return (
    <div className="flex min-w-0 items-center gap-2 px-2 py-1.5">
      <span className="min-w-0 grow truncate">
        {slackChannelItem(form, row)}
      </span>
      <span className="shrink-0 text-ui-xs text-muted-foreground">
        Starts on
      </span>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="min-w-0 max-w-[42%] shrink"
            aria-label={`Starts on for ${mention}: ${summary}`}
            aria-invalid={!isValidSelection(selection)}
            disabled={locked}
          >
            <span className="truncate">{summary}</span>
            <ChevronDown aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          role="group"
          aria-label={`Starts on for ${mention}`}
          className="w-fit min-w-44 max-w-56"
        >
          <ChannelRules
            row={row}
            label={mention}
            locked={locked}
            removeLocked={removeLocked}
            onChange={(selection) => form.setSelection(row.id, selection)}
            onRemove={null}
          />
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={`Remove ${mention}`}
        disabled={removeLocked}
        onClick={() => form.removeChannel(row.id)}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}

function focusHandle(node: HTMLDivElement | null): void {
  node?.querySelector("input")?.focus();
}

function SlackHandle({
  form,
  locked,
  field,
}: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  readonly field: ReactNode;
}): ReactNode {
  const [editing, setEditing] = useState(false);
  const clipboard = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: null,
  });
  const handle = handleOfInput(form.handleText);
  const phone = useBotEditorSheet();
  const fallback =
    form.slackRefusal === "handle_taken" ? null : form.slackFallback;
  if (phone && fallback === null) return field;
  const text = fallback?.address ?? `@${handle}`;
  const needsField = form.slackRefusal !== null && fallback === null;
  if (editing || !isValidHandle(handle) || needsField)
    return (
      <div
        ref={editing || needsField ? focusHandle : undefined}
        onFocusCapture={() => setEditing(true)}
      >
        {field}
      </div>
    );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-ui-sm font-medium">Type</span>
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          className="min-w-0 truncate rounded-md border bg-foreground/5 px-1.5 py-0.5 font-mono text-ui-xs hover:bg-foreground/10"
          disabled={locked}
          aria-label="Edit handle"
          onClick={() => setEditing(true)}
        >
          {text}
        </button>
        <Button
          type="button"
          size={phone ? "icon-sm-touch" : "icon-xs"}
          variant="ghost"
          aria-label={clipboard.copied ? "Copied" : "Copy text"}
          onClick={() => clipboard.copy(text)}
        >
          {clipboard.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </Button>
      </div>
    </div>
  );
}

function channelDetails({
  entry,
  form,
  locked,
  removeLocked,
  row,
  onRules,
  back,
}: {
  readonly entry: BotChannel;
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  readonly removeLocked: boolean;
  readonly row: SlackChannelRow | undefined;
  readonly onRules: ((id: string) => void) | null;
  readonly back: () => void;
}): ReactNode {
  if (entry.state !== "connected" || entry.provider !== "slack") return null;
  if (row === undefined)
    return (
      <SlackPicker
        form={form}
        locked={locked}
        removeLocked={removeLocked}
        onRules={onRules}
      />
    );
  return (
    <ChannelRules
      row={row}
      label={slackChannelMention(form, row)}
      locked={locked}
      removeLocked={removeLocked}
      onChange={(selection) => form.setSelection(row.id, selection)}
      onRemove={() => {
        form.removeChannel(row.id);
        back();
      }}
    />
  );
}
