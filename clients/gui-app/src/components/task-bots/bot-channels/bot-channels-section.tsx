import { useCallback, useId, useState, type ReactNode } from "react";
import { Hash } from "lucide-react";
import { connectorBotAudienceSchema } from "@traycer/protocol/environment/connector-bot-audience";
import type {
  BotChannel,
  BotChannelProvider,
  ConnectedBotChannel,
  SlackChannelRefusal,
  SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  AUDIENCE_LABELS,
  BOT_CHANNELS_COPY,
  SLACK_REFUSAL_COPY,
} from "@/components/task-bots/bot-channels/bot-channels-copy";
import {
  channelIdOfScopeKey,
  handleOfInput,
  isValidEmojiInput,
  isValidHandle,
  slackHandleFieldHints,
  type SlackChannelSelection,
} from "@/components/task-bots/bot-channels/slack-channel-model";
import type {
  BotChannelsForm,
  SlackChannelRow,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { SlackMark } from "@/components/icons/slack-mark";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotChannelUpdateMutation,
  type BotChannelUpdate,
} from "@/hooks/bot-connectors/use-bot-channel-update-mutation";
import { useChannelScopeOptionsQuery } from "@/hooks/bot-connectors/use-channel-scope-options-query";
import { useTelegramClaimMutation } from "@/hooks/bot-connectors/use-telegram-claim-mutation";
import { navigateToSettingsSection } from "@/lib/settings-navigation";

/**
 * Where people talk to the bot: one row per chat platform the server offers
 * it, in the server's order. Drawn only when the server offers one; a read
 * the server refused draws nothing, and an outage says so with a retry.
 */
export function BotChannelsSection(props: {
  readonly form: BotChannelsForm;
  /** The settings Save is running: every field holds what it sent. */
  readonly disabled: boolean;
  readonly saveDisabled: boolean;
}): ReactNode {
  const { form } = props;
  const headingId = useId();
  const { channels } = form;
  if (channels.isError) {
    if (!isOutage(channels.error)) return null;
    return (
      <SectionFrame headingId={headingId}>
        <LoadFailed
          fetching={channels.isFetching}
          onRetry={() => void channels.refetch()}
        />
      </SectionFrame>
    );
  }
  if (channels.data === undefined) {
    if (channels.fetchStatus === "idle") return null;
    return (
      <SectionFrame headingId={headingId}>
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      </SectionFrame>
    );
  }
  if (channels.data.length === 0) return null;
  const locked = !form.canEdit || props.disabled;
  const needsSetup = channels.data.filter(
    (entry) => entry.state === "not_connected" && entry.provider !== "telegram",
  );
  return (
    <SectionFrame headingId={headingId}>
      {form.canEdit && needsSetup.length > 0 ? (
        <p className="text-ui-xs text-muted-foreground">
          {BOT_CHANNELS_COPY.setup(
            needsSetup.length === 1
              ? connectorProviderLabel(needsSetup[0].provider)
              : "a service",
          )}
        </p>
      ) : null}
      {channels.data.map((entry) => (
        <ChannelEntry
          key={entry.provider}
          form={form}
          entry={entry}
          locked={locked}
        />
      ))}
      <AudienceField form={form} locked={locked} />
      {!locked && form.writes.length > 0 && !props.saveDisabled ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {BOT_CHANNELS_COPY.saveChanges}
        </p>
      ) : null}
    </SectionFrame>
  );
}

function ChannelEntry(props: {
  readonly form: BotChannelsForm;
  readonly entry: BotChannel;
  readonly locked: boolean;
}): ReactNode {
  const { form, entry, locked } = props;
  if (entry.state === "not_connected") {
    return entry.provider === "telegram" ? (
      <TelegramNotConnectedRow form={form} locked={locked} />
    ) : (
      <NotConnectedRow provider={entry.provider} />
    );
  }
  return entry.provider === "slack" ? (
    <SlackChannel form={form} slack={entry} locked={locked} />
  ) : (
    <InstallChannel form={form} channel={entry} locked={locked} />
  );
}

function SectionFrame(props: {
  readonly headingId: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section aria-labelledby={props.headingId} className="flex flex-col gap-3">
      <span
        id={props.headingId}
        className="text-ui-sm font-medium text-foreground"
      >
        {BOT_CHANNELS_COPY.section}
      </span>
      {props.children}
    </section>
  );
}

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

function ChannelTitle(props: {
  readonly provider: BotChannelProvider;
}): ReactNode {
  return (
    <span className="flex items-center gap-2 text-ui-sm font-medium text-foreground">
      {props.provider === "slack" ? (
        <SlackMark className="size-3.5" />
      ) : (
        <span aria-hidden className="contents">
          <ConnectorMarkImage
            id={props.provider}
            className="size-3.5"
            fallback={<ExternalProviderMark provider={props.provider} />}
          />
        </span>
      )}
      {connectorProviderLabel(props.provider)}
    </span>
  );
}

function ConnectedLabel(): ReactNode {
  return (
    <span className="text-ui-sm text-muted-foreground">
      {BOT_CHANNELS_COPY.connected}
    </span>
  );
}

function PressSpinner(props: { readonly pending: boolean }): ReactNode {
  return props.pending ? (
    <AgentSpinningDots
      className="ml-1"
      testId={undefined}
      variant={undefined}
    />
  ) : null;
}

/** A Connect or Disconnect that failed for no reason Slack gave. */
function ActionFailed(props: { readonly action: BotChannelUpdate }): ReactNode {
  return (
    <p className="text-ui-xs text-destructive">
      {props.action.enabled
        ? BOT_CHANNELS_COPY.connectFailed
        : BOT_CHANNELS_COPY.disconnectFailed}
    </p>
  );
}

/** The platform is offered, but its install lives on the Connectors page. */
function NotConnectedRow(props: {
  readonly provider: BotChannelProvider;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ChannelTitle provider={props.provider} />
      <span className="text-ui-sm text-muted-foreground">
        {BOT_CHANNELS_COPY.notConnected}
      </span>
      <Button
        type="button"
        variant="link"
        size="xs"
        aria-label={`${BOT_CHANNELS_COPY.connectors} to set up ${connectorProviderLabel(props.provider)}`}
        onClick={() => navigateToSettingsSection("mcp-servers")}
      >
        {BOT_CHANNELS_COPY.connectors}
      </Button>
    </div>
  );
}

/**
 * Telegram has no install on the Connectors page: Connect has Telegram make
 * this bot its own Telegram bot, which the person confirms in Telegram.
 */
function TelegramNotConnectedRow(props: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
}): ReactNode {
  const { form } = props;
  const claim = useTelegramClaimMutation(form.bot, form.pressTelegram);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <ChannelTitle provider="telegram" />
        <span className="text-ui-sm text-muted-foreground">
          {BOT_CHANNELS_COPY.notConnected}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="ml-auto"
          aria-label={`${BOT_CHANNELS_COPY.connect} ${connectorProviderLabel("telegram")}`}
          disabled={props.locked || claim.isPending}
          onClick={() => claim.mutate()}
        >
          {BOT_CHANNELS_COPY.connect}
          <PressSpinner pending={claim.isPending} />
        </Button>
      </div>
      {claim.isError ? (
        <p className="text-ui-xs text-destructive">
          {BOT_CHANNELS_COPY.connectFailed}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Discord, Teams, or this bot's own Telegram bot: Connect and Disconnect
 * turn the bot on and off there. A Discord or Teams Connect names the one
 * channel the bot answers in; Telegram shows the bot's @username.
 */
function InstallChannel(props: {
  readonly form: BotChannelsForm;
  readonly channel: Exclude<ConnectedBotChannel, SlackConnectedChannel>;
  readonly locked: boolean;
}): ReactNode {
  const { form, channel, locked } = props;
  const update = useBotChannelUpdateMutation(form.bot, null);
  const pending = update.isPending;
  const action = channel.enabled
    ? BOT_CHANNELS_COPY.disconnect
    : BOT_CHANNELS_COPY.connect;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <ChannelTitle provider={channel.provider} />
        {channel.enabled ? <ConnectedLabel /> : null}
        {channel.provider === "telegram" ? (
          <span className="min-w-0 truncate text-ui-sm text-muted-foreground">
            @{channel.handle}
          </span>
        ) : null}
        {!channel.enabled && channel.provider !== "telegram" ? (
          <ScopedConnect
            form={form}
            provider={channel.provider}
            installKey={channel.installKey}
            disabled={locked || pending}
            pending={pending}
            onPick={(teamKey, scopeKey) => {
              if (channel.provider === "discord") {
                update.mutate({
                  provider: "discord",
                  installKey: channel.installKey,
                  enabled: true,
                  scopeKey,
                });
              } else if (teamKey !== null) {
                update.mutate({
                  provider: "teams",
                  installKey: channel.installKey,
                  enabled: true,
                  teamKey,
                  scopeKey,
                });
              }
            }}
          />
        ) : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="ml-auto"
            aria-label={`${action} ${connectorProviderLabel(channel.provider)}`}
            disabled={locked || pending}
            onClick={() =>
              update.mutate({
                provider: channel.provider,
                installKey: channel.installKey,
                enabled: !channel.enabled,
              })
            }
          >
            {action}
            <PressSpinner pending={pending} />
          </Button>
        )}
      </div>
      {update.isError ? <ActionFailed action={update.variables} /> : null}
    </div>
  );
}

/**
 * Connect for Discord or Teams: opens the channels the bot may answer in
 * (under each Teams team), read when opened; picking one connects it there.
 */
function ScopedConnect(props: {
  readonly form: BotChannelsForm;
  readonly provider: "discord" | "teams";
  readonly installKey: string;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onPick: (teamKey: string | null, scopeKey: string) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const focusInput = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
  }, []);
  const options = useChannelScopeOptionsQuery(props.form.bot, {
    provider: props.provider,
    installKey: props.installKey,
    open,
  });
  const groups = (options.data ?? []).filter(
    (group) => group.channels.length > 0,
  );
  const hasFailedGroups = (options.data ?? []).some((group) => group.failed);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="ml-auto"
          aria-label={`${BOT_CHANNELS_COPY.connect} ${connectorProviderLabel(props.provider)}`}
          disabled={props.disabled}
        >
          {BOT_CHANNELS_COPY.connect}
          <PressSpinner pending={props.pending} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end">
        {options.isError ? (
          <LoadFailed
            fetching={options.isFetching}
            onRetry={() => void options.refetch()}
          />
        ) : null}
        {options.isPending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {options.isSuccess ? (
          <Command
            variant="embedded"
            selection="flat"
            label={BOT_CHANNELS_COPY.section}
          >
            <CommandInput ref={focusInput} />
            <CommandList>
              {groups.map((group) => (
                <CommandGroup
                  key={group.team === null ? "" : group.team.key}
                  heading={group.team?.label}
                >
                  {group.channels.map((option) => (
                    <CommandItem
                      key={option.key}
                      value={`${group.team?.label ?? ""} ${option.label} ${option.key}`}
                      onSelect={() => {
                        setOpen(false);
                        props.onPick(
                          group.team === null ? null : group.team.key,
                          option.key,
                        );
                      }}
                    >
                      <Hash className="size-3.5" aria-hidden />
                      <span className="truncate">{option.label}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        ) : null}
        {hasFailedGroups ? (
          <LoadFailed
            fetching={options.isFetching}
            onRetry={() => void options.refetch()}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** Slack's row, the handle, and the channels the bot listens in. */
function SlackChannel(props: {
  readonly form: BotChannelsForm;
  readonly slack: SlackConnectedChannel;
  readonly locked: boolean;
}): ReactNode {
  const { form, slack, locked } = props;
  const update = useBotChannelUpdateMutation(form.bot, form.connectPicture);
  const handle = handleOfInput(form.handleText);
  const action = slack.enabled
    ? BOT_CHANNELS_COPY.disconnect
    : BOT_CHANNELS_COPY.connect;
  const failure = slackActionFailure(
    slack.installKey,
    update.variables,
    update.error,
  );
  const refusal = failure.refusal ?? form.slackRefusal;
  const pending = update.isPending;
  const disabled = locked || pending;
  const handleHintId = useId();
  const connectBlocked = !slack.enabled && !isValidHandle(handle);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <ChannelTitle provider="slack" />
        {slack.enabled ? <ConnectedLabel /> : null}
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="ml-auto"
          aria-label={`${action} ${connectorProviderLabel(slack.provider)}`}
          aria-describedby={connectBlocked ? handleHintId : undefined}
          disabled={disabled || connectBlocked}
          onClick={() =>
            update.mutate(
              slack.enabled
                ? {
                    provider: "slack",
                    installKey: slack.installKey,
                    enabled: false,
                    handle: null,
                  }
                : {
                    provider: "slack",
                    installKey: slack.installKey,
                    enabled: true,
                    handle,
                  },
            )
          }
        >
          {action}
          <PressSpinner pending={pending} />
        </Button>
      </div>
      {refusal !== null && refusal !== "handle_taken" ? (
        <p className="text-ui-xs text-muted-foreground">
          {SLACK_REFUSAL_COPY[refusal]}
        </p>
      ) : null}
      {failure.action === null ? null : (
        <ActionFailed action={failure.action} />
      )}
      <HandleField
        text={form.handleText}
        taken={refusal === "handle_taken"}
        disabled={disabled}
        connecting={!slack.enabled && refusal === null}
        descriptionId={handleHintId}
        onChange={(text) => {
          update.reset();
          form.setHandleText(text);
        }}
      />
      <ChannelList form={form} locked={locked} />
    </div>
  );
}

/** The provider row stays mounted through an install change and its pending readback. */
function slackActionFailure(
  installKey: string,
  action: BotChannelUpdate | undefined,
  error: Error | null,
): {
  readonly refusal: SlackChannelRefusal | null;
  readonly action: BotChannelUpdate | null;
} {
  if (error === null || action?.installKey !== installKey) {
    return { refusal: null, action: null };
  }
  if (
    error instanceof BotConnectorSettingsError &&
    error.failure.kind === "channel_refused"
  ) {
    return { refusal: error.failure.code, action: null };
  }
  return { refusal: null, action };
}

function HandleField(props: {
  readonly text: string;
  readonly taken: boolean;
  readonly disabled: boolean;
  readonly connecting: boolean;
  readonly descriptionId: string;
  readonly onChange: (text: string) => void;
}): ReactNode {
  const inputId = useId();
  const hints = slackHandleFieldHints(props);
  const { invalid, formatHint, showFormatHint, showConnectHint } = hints;
  const handle = handleOfInput(props.text);
  const described =
    props.taken || showFormatHint || showConnectHint
      ? props.descriptionId
      : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId}>{BOT_CHANNELS_COPY.handle}</Label>
      <InputGroup>
        <InputGroupAddon align="inline-start">
          <InputGroupText>@</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={inputId}
          value={props.text}
          disabled={props.disabled}
          aria-invalid={invalid}
          aria-describedby={described}
          onChange={(event) => props.onChange(event.target.value)}
        />
      </InputGroup>
      {props.taken ? (
        <p id={props.descriptionId} className="text-ui-xs text-destructive">
          {SLACK_REFUSAL_COPY.handle_taken}
        </p>
      ) : null}
      {!props.taken && showFormatHint ? (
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
      {showConnectHint ? (
        <p
          id={props.descriptionId}
          className="text-ui-xs text-muted-foreground"
        >
          {BOT_CHANNELS_COPY.connectHandle}
        </p>
      ) : null}
    </div>
  );
}

/** The channels the bot listens in, what starts it in each, and Add channel. */
function ChannelList(props: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
}): ReactNode {
  const { form, locked } = props;
  const labelId = useId();
  if (form.channelList === "refused") return null;
  const labels = new Map(
    (form.options.data ?? []).map((option) => [option.key, option.label]),
  );
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-2">
      <span id={labelId} className="text-ui-sm font-medium text-foreground">
        {BOT_CHANNELS_COPY.channels}
      </span>
      {form.channelList === "ready" ? (
        <ReadyChannelList form={form} locked={locked} labels={labels} />
      ) : null}
      {form.channelList === "pending" ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {form.channelList === "outage" ? (
        <LoadFailed
          fetching={form.channelListFetching}
          onRetry={form.retryChannelList}
        />
      ) : null}
    </div>
  );
}

/** The bound rows and Add channel, once the bot's stored rows are known. */
function ReadyChannelList(props: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  readonly labels: ReadonlyMap<string, string>;
}): ReactNode {
  const { form, locked, labels } = props;
  return (
    <>
      {form.rows.map((row) => (
        <ChannelRow
          key={row.id}
          row={row}
          label={labels.get(row.scopeKey) ?? channelIdOfScopeKey(row.scopeKey)}
          locked={locked}
          onRemove={() => form.removeChannel(row.id)}
          onChange={(selection) => form.setSelection(row.id, selection)}
        />
      ))}
      <AddChannel form={form} locked={locked} />
    </>
  );
}

function ChannelRow(props: {
  readonly row: SlackChannelRow;
  readonly label: string;
  readonly locked: boolean;
  readonly onRemove: () => void;
  readonly onChange: (selection: SlackChannelSelection) => void;
}): ReactNode {
  const { row, locked } = props;
  const { selection } = row;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 items-center gap-1 text-ui-sm font-medium text-foreground">
          <Hash className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{props.label}</span>
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-auto"
          disabled={locked}
          onClick={props.onRemove}
        >
          {BOT_CHANNELS_COPY.remove}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <TriggerCheckbox
          label={BOT_CHANNELS_COPY.mention}
          checked={selection.mention}
          disabled={locked}
          onChange={(mention) => props.onChange({ ...selection, mention })}
        />
        <TriggerCheckbox
          label={BOT_CHANNELS_COPY.everyMessage}
          checked={selection.everyMessage}
          disabled={locked}
          onChange={(everyMessage) =>
            props.onChange({ ...selection, everyMessage })
          }
        />
        <TriggerCheckbox
          label={BOT_CHANNELS_COPY.emoji}
          checked={selection.emoji}
          disabled={locked}
          onChange={(emoji) => props.onChange({ ...selection, emoji })}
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
            props.onChange({ ...selection, emojiName: event.target.value })
          }
        />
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

/** Opens the install's channels not yet bound; picking one adds its row. */
function AddChannel(props: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
}): ReactNode {
  const { form } = props;
  const [open, setOpen] = useState(false);
  const focusInput = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
  }, []);
  const bound = new Set(form.rows.map((row) => row.scopeKey));
  const choices = (form.options.data ?? []).filter(
    (option) => !bound.has(option.key),
  );
  const loading = form.options.isFetching && form.options.data === undefined;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="self-start"
          disabled={props.locked || loading || choices.length === 0}
        >
          {BOT_CHANNELS_COPY.addChannel}
          {loading ? (
            <AgentSpinningDots
              className="ml-1"
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start">
        <Command
          variant="embedded"
          selection="flat"
          label={BOT_CHANNELS_COPY.addChannel}
        >
          <CommandInput ref={focusInput} />
          <CommandList>
            <CommandGroup>
              {choices.map((option) => (
                <CommandItem
                  key={option.key}
                  value={`${option.label} ${option.key}`}
                  onSelect={() => {
                    form.addChannel(option.key);
                    setOpen(false);
                  }}
                >
                  <Hash className="size-3.5" aria-hidden />
                  <span className="truncate">{option.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function AudienceField(props: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
}): ReactNode {
  const { form } = props;
  const labelId = useId();
  const value = form.audienceValue;
  const failed =
    form.audienceRead === "outage" ? (
      <LoadFailed
        fetching={form.audienceFetching}
        onRetry={form.retryAudience}
      />
    ) : null;
  if (value === null) return failed;
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-ui-sm font-medium text-foreground">
        {BOT_CHANNELS_COPY.audience}
      </span>
      <Select
        value={value}
        disabled={props.locked}
        onValueChange={(next) => {
          const parsed = connectorBotAudienceSchema.safeParse(next);
          if (parsed.success) form.setAudience(parsed.data);
        }}
      >
        <SelectTrigger aria-labelledby={labelId} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {connectorBotAudienceSchema.options.map((audience) => (
            <SelectItem key={audience} value={audience}>
              {AUDIENCE_LABELS[audience]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {failed}
    </div>
  );
}
