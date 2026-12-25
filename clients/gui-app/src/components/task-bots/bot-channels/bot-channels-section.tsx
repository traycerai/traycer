import {
  Fragment,
  useEffect,
  useEffectEvent,
  useId,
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
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  BOT_CHANNELS_COPY,
  SLACK_REFUSAL_COPY,
} from "@/components/task-bots/bot-channels/bot-channels-copy";
import {
  channelIdOfScopeKey,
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
import type {
  BotChannelsForm,
  SlackChannelRow,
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
} from "./channel-row";
import { MentionDetails, MentionPanel } from "./mention-panel";
import type { BotMentionsForm } from "./use-bot-mentions";
import type { MentionProvider, MentionService } from "./mention-model";
import { ChannelSubmenu } from "./channel-submenu";
import {
  SlackAppChannel,
  type BotChannelConnectOptions,
} from "./slack-app-channel";
import { TeamsAppChannel } from "./teams-app-channel";
import { addedTeams, teamsAppInTeams } from "./teams-row";
import { TelegramChannel } from "./telegram-channel";
import { teamsRowShown, useTeamsRow } from "./use-teams-row";
import { BotAddToTeam } from "@/components/settings/environment/add-to-team-button";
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
          Remove #{props.label}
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

function slackLabel(form: BotChannelsForm, row: SlackChannelRow): string {
  return (
    form.options.data?.find((option) => option.key === row.scopeKey)?.label ??
    channelIdOfScopeKey(row.scopeKey)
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
  return (
    <>
      {onRules !== null ? handleField : null}
      {refusal !== null && refusal !== "handle_taken" ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {SLACK_REFUSAL_COPY[refusal]}
        </p>
      ) : null}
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
      {onRules === null ? (
        <SlackHandle form={form} locked={locked} field={handleField} />
      ) : null}
      {form.channelList === "ready" && onRules !== null ? (
        <>
          {form.rows.length > 0 ? (
            <span className="text-ui-xs font-medium text-muted-foreground">
              Channels
            </span>
          ) : null}
          {form.rows.map((row) => {
            const label = slackLabel(form, row);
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
                aria-label={`#${label}`}
                onClick={() => onRules(row.id)}
              >
                <span className="min-w-0 truncate">#{label}</span>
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
          `#${slackLabel(form, row)}`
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
  readonly mentions: BotMentionsForm;
  readonly profile?: string;
  readonly sandboxRemoved?: boolean;
  readonly form: BotChannelsForm;
  readonly disabled: boolean;
  /** Opens the bot's name, for a service that can't take the one it has. */
  readonly onRename: () => void;
  readonly onConnect: (
    provider: BotChannelProvider | MentionProvider,
    success: () => void,
    options: BotChannelConnectOptions | undefined,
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

function offersNothing(form: BotChannelsForm): boolean {
  const { channels, slackApp, teamsApp } = form;
  return !slackApp.own && !teamsApp.own && channels.data?.length === 0;
}

export function BotChannelsSection(props: ChannelSectionProps): ReactNode {
  const { form, mentions } = props;
  const { channels } = form;
  useRenamedBotMentionsQuery(
    form.bot,
    !props.disabled && mentions.installed.length > 0 && !mentions.pending,
  );
  // Slack and Telegram draw from the channels read, the rest from the
  // mentions read, so neither hides the other by failing.
  const chats = channels.isError ? null : (channels.data ?? null);
  const mentionPart =
    mentions.services.length > 0 ||
    mentions.unavailable ||
    mentions.failed ||
    mentions.pending;
  if (!mentionPart && (chats === null || offersNothing(form)))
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
    <ChannelList {...props} channels={chats ?? []} chatsRead={chats !== null} />
  );
}

/**
 * Whether the mentions read answers not found because it only answers for a
 * bot with a computer, and to somebody who may change it. The channels read
 * says whether this person may, so nothing is a failure until it has.
 */
function mentionsRefused(
  form: BotChannelsForm,
  mentions: BotMentionsForm,
  sandboxRemoved: boolean,
): boolean {
  return (
    mentions.notFound &&
    (sandboxRemoved || !form.canEdit || form.channels.isPending)
  );
}

function MentionStatus({
  mentions,
  refused,
  locked,
  sandboxRemoved,
}: {
  mentions: BotMentionsForm;
  /** The read's own answer for this person or bot, which no retry changes. */
  refused: boolean;
  locked: boolean;
  sandboxRemoved: boolean;
}) {
  return (
    <>
      {sandboxRemoved ? <SandboxRemovedLine /> : null}
      {mentions.failed && !refused ? (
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
  const removeLocked = !props.form.canEdit || props.disabled;
  return {
    sandboxRemoved,
    removeLocked,
    locked: removeLocked || sandboxRemoved,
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

/** Tall enough for a finger without making the row taller. */
const CONNECT_CLASS = "pointer-coarse:-my-2 pointer-coarse:min-h-11";

interface ServiceRow {
  readonly provider: BotChannelProvider | MentionProvider;
  readonly connected: boolean;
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

function useChatListening(args: {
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
    connected: teamsAppInTeams(teamsApp, form.teamsApp.pending),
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
  return {
    slack,
    teams,
    close: () => {
      slack.close();
      teams.close();
    },
    panels: [slack.panel, teams.panel].filter((panel) => panel !== null),
  };
}

function ChannelList(
  props: ChannelSectionProps & {
    readonly channels: readonly BotChannel[];
    /** The channels read has a usable answer; without one only mentions draw. */
    readonly chatsRead: boolean;
  },
): ReactNode {
  const { form, channels, mentions, chatsRead } = props;
  const { panel } = form;
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const { sandboxRemoved, removeLocked, locked } = channelLocks(props);
  // A press here waits for a running name check, or leaves it to finish.
  const mentionRowLocked = locked || mentions.pending;
  const mentionProps = {
    bot: form.bot,
    profile: props.profile ?? "",
    locked: mentionRowLocked || mentions.names.pending,
    form: mentions,
  };
  const chatListening = useChatListening({
    form,
    mentions,
    disabled: props.disabled,
    locked,
  });
  const teams = useTeamsRow({
    teamsApp: form.teamsApp,
    bot: form.bot,
    named: form.named,
    canEdit: form.canEdit,
    removalsOnly: sandboxRemoved,
    everythingIn: chatListening.teams.everythingIn,
    onOpenPanel: () =>
      mentions.leave(() => {
        form.setPanel(null);
        chatListening.close();
      }),
    onRename: props.onRename,
  });
  function setPanel(next: BotChannelProvider | null) {
    mentions.leave(() => {
      chatListening.close();
      // A panel that only closes leaves the list of teams as it is.
      if (next !== null) teams.closePanel();
      form.setPanel(next);
    });
  }
  function chatMenu(provider: BotChannelProvider): ChannelRowMenu {
    const expanded = panel === provider;
    return {
      expanded,
      disabled: props.disabled || slackBlocked(form, provider),
      setAnchor,
      onPress: () => setPanel(expanded ? null : provider),
    };
  }
  function connectRow(
    provider: ServiceRow["provider"],
    disabled: boolean,
    onPress: () => void,
  ): ServiceRow | null {
    if (sandboxRemoved) return null;
    const expanded = panel === provider;
    const connect = (
      <Button
        type="button"
        size="xs"
        variant="outline"
        className={CONNECT_CLASS}
        aria-label={`Connect ${connectorProviderLabel(provider)}`}
        aria-expanded={provider === "telegram" ? expanded : undefined}
        ref={expanded ? setAnchor : undefined}
        disabled={disabled}
        onClick={onPress}
      >
        {BOT_CHANNELS_COPY.connect}
      </Button>
    );
    return {
      provider,
      connected: false,
      row: (
        <ChannelRow provider={provider} menu={null}>
          <div className="ml-auto flex items-center gap-2">
            {provider === "teams" && form.canEdit && !form.teamsApp.own ? (
              <BotAddToTeam
                hostId={props.hostId}
                disabled={disabled}
                buttonClassName={CONNECT_CLASS}
                onAdded={mentions.retry}
              >
                {connect}
              </BotAddToTeam>
            ) : (
              connect
            )}
          </div>
        </ChannelRow>
      ),
    };
  }
  function chatRow(entry: BotChannel): ServiceRow | null {
    const { provider } = entry;
    if (provider === "teams" && form.teamsApp.own) return null;
    // Until the two reads agree, the mentions' row is the only one.
    if (mentions.services.some((service) => service.provider === provider))
      return null;
    if (sandboxRemoved && entry.state === "connected" && !entry.enabled)
      return null;
    if (entry.state === "connected" && provider === "telegram")
      return {
        provider,
        connected: true,
        row: (
          <ChannelRow provider={provider} menu={chatMenu(provider)}>
            <ChannelRowDetails>
              <TypedText {...handleTextOf(entry.handle)} />
            </ChannelRowDetails>
          </ChannelRow>
        ),
      };
    if (provider === "telegram") {
      const { disabled, onPress } = chatMenu(provider);
      return connectRow(provider, locked || disabled, onPress);
    }
    if (entry.state === "connected" && provider === "slack")
      return {
        provider,
        connected: true,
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
    return connectRow(provider, locked, () =>
      props.onConnect(provider, mentions.retry, undefined),
    );
  }
  function mentionRow(service: MentionService): ServiceRow | null {
    const { provider, choice } = service;
    // A bot that answers through the app all bots share keeps this row. The
    // shared app isn't offered to any other bot.
    if (provider === "teams" && form.teamsApp.own && !service.answers)
      return null;
    if (choice === null)
      return connectRow(provider, mentionRowLocked, () =>
        props.onConnect(provider, mentions.retry, undefined),
      );
    if (sandboxRemoved && !service.answers) return null;
    const on = choice.state !== "removed";
    const expanded = mentions.active === service;
    return {
      provider,
      connected: true,
      row: (
        <ChannelRow
          provider={provider}
          menu={
            on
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
  function ownSlackRow(): ServiceRow {
    return {
      provider: "slack",
      connected: true,
      row: (
        <ChannelRow
          provider="slack"
          menu={beforeMenuPress(chatListening.slack.menu, () => {
            chatListening.teams.close();
            teams.closePanel();
          })}
        >
          <div className="flex min-w-0 flex-1 [&_:is(a,button)]:relative">
            <SlackAppChannel
              slackApp={form.slackApp}
              locked={removeLocked}
              onConnect={props.onConnect}
              onHandle={() => form.setPanel("slack")}
            />
          </div>
        </ChannelRow>
      ),
    };
  }
  function ownTeamsRow(): ServiceRow | null {
    if (!form.teamsApp.own) return null;
    if (teamsRowShown(teams))
      return {
        provider: "teams",
        connected: true,
        row: (
          <TeamsAppChannel
            teams={teams}
            botName={form.named.name}
            menu={beforeMenuPress(chatListening.teams.menu, teams.closePanel)}
            canEdit={form.canEdit}
            removalsOnly={sandboxRemoved}
            disabled={props.disabled}
          />
        ),
      };
    return teams.add === null ? null : connectRow("teams", locked, teams.add);
  }
  const teamsApp = ownTeamsRow();
  const rows = [
    ...(teamsApp === null ? [] : [{ ...teamsApp, key: "teams-app" }]),
    ...[
      ...(chatsRead && ownSlackShown(form, sandboxRemoved)
        ? [ownSlackRow()]
        : []),
      ...channels.flatMap((entry) => chatRow(entry) ?? []),
      ...mentions.services.flatMap((service) => mentionRow(service) ?? []),
    ].map((entry) => ({ ...entry, key: entry.provider })),
  ].sort(
    (left, right) =>
      Number(right.connected) - Number(left.connected) ||
      placeOf(left.provider) - placeOf(right.provider),
  );
  const active = channels.find((entry) => entry.provider === panel);
  return (
    <section
      aria-label={BOT_CHANNELS_COPY.section}
      className="flex min-w-0 flex-col gap-3"
    >
      <UnavailableChannels form={form} disabled={props.disabled} />
      {chatsRead ? null : <ChannelsReadStatus channels={form.channels} />}
      <MentionStatus
        mentions={mentions}
        refused={mentionsRefused(form, mentions, sandboxRemoved)}
        locked={removeLocked}
        sandboxRemoved={sandboxRemoved}
      />
      {rows.length === 0 ? null : (
        <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60">
          {rows.map(({ key, row }) => (
            <Fragment key={key}>{row}</Fragment>
          ))}
        </div>
      )}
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
const SERVICE_ORDER: readonly ServiceRow["provider"][] = [
  "slack",
  "discord",
  "teams",
  "telegram",
  "github",
  "gitlab",
  "linear",
  "jira",
];
function placeOf(provider: ServiceRow["provider"]): number {
  return SERVICE_ORDER.indexOf(provider);
}

function handleTextOf(handle: string): {
  readonly text: string;
  readonly copy: string;
} {
  const text = `@${handle.replace(/^@/u, "")}`;
  return { text, copy: text };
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
          {shown === "" ? null : <TypedText {...handleTextOf(shown)} />}
          {form.rows.map((row) => (
            <span
              key={row.id}
              className="max-w-full truncate rounded-md bg-foreground/6 px-2 py-1 text-ui-xs text-muted-foreground"
            >
              #{slackLabel(form, row)}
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
  const label = slackLabel(form, row);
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
      <span className="min-w-0 grow truncate">#{label}</span>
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
            aria-label={`Starts on for #${label}: ${summary}`}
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
          aria-label={`Starts on for #${label}`}
          className="w-fit min-w-44 max-w-56"
        >
          <ChannelRules
            row={row}
            label={label}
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
        aria-label={`Remove #${label}`}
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
  const text = `@${handle}`;
  if (editing || !isValidHandle(handle) || form.slackRefusal !== null)
    return (
      <div
        ref={editing || form.slackRefusal !== null ? focusHandle : undefined}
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
          size="icon-xs"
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
  if (entry.provider === "telegram")
    return (
      <TelegramChannel
        form={form}
        entry={entry}
        locked={locked}
        // The switch is also how a running Telegram bot is turned off.
        switchLocked={
          entry.state === "connected" && entry.enabled ? removeLocked : locked
        }
      />
    );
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
      label={slackLabel(form, row)}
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
