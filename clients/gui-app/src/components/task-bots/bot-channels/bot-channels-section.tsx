import { useId, useState, type ReactNode } from "react";
import { Hash } from "lucide-react";
import { connectorBotAudienceSchema } from "@traycer/protocol/environment/connector-bot-audience";
import type {
  SlackChannelRefusal,
  SlackConnectedChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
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
  type SlackChannelSelection,
} from "@/components/task-bots/bot-channels/slack-channel-model";
import type {
  BotChannelsForm,
  SlackChannelRow,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { SlackMark } from "@/components/icons/slack-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandGroup,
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
import { navigateToSettingsSection } from "@/lib/settings-navigation";

/**
 * Where people talk to the bot. Drawn only when the server offers a channel
 * service for it; a read the server refused draws nothing, and an outage
 * says so with a retry.
 */
export function BotChannelsSection(props: {
  readonly form: BotChannelsForm;
  /** The settings Save is running: every field holds what it sent. */
  readonly disabled: boolean;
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
  const entry = channels.data.at(0);
  if (entry === undefined) return null;
  const locked = !form.canEdit || props.disabled;
  return (
    <SectionFrame headingId={headingId}>
      {entry.state === "not_connected" ? (
        <SlackNotConnectedRow />
      ) : (
        <SlackChannel form={form} slack={entry} locked={locked} />
      )}
      <AudienceField form={form} locked={locked} />
    </SectionFrame>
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

function SlackTitle(): ReactNode {
  return (
    <span className="flex items-center gap-2 text-ui-sm font-medium text-foreground">
      <SlackMark className="size-3.5" />
      {BOT_CHANNELS_COPY.slack}
    </span>
  );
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

/** Slack is offered, but its install lives on the Connectors page. */
function SlackNotConnectedRow(): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SlackTitle />
      <span className="text-ui-sm text-muted-foreground">
        {BOT_CHANNELS_COPY.notConnected}
      </span>
      <Button
        type="button"
        variant="link"
        size="xs"
        onClick={() => navigateToSettingsSection("mcp-servers")}
      >
        {BOT_CHANNELS_COPY.connectors}
      </Button>
    </div>
  );
}

/** Slack's row, the handle, and the channels the bot listens in. */
function SlackChannel(props: {
  readonly form: BotChannelsForm;
  readonly slack: SlackConnectedChannel;
  readonly locked: boolean;
}): ReactNode {
  const { form, slack, locked } = props;
  const update = useBotChannelUpdateMutation(form.bot, form.connectedAvatar);
  const handle = handleOfInput(form.handleText);
  const updateRefusal = refusalOf(update.error);
  const refusal = updateRefusal ?? slack.refusal;
  const failedAction =
    update.isError && updateRefusal === null ? update.variables : null;
  const pending = update.isPending;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SlackTitle />
        {slack.enabled ? (
          <span className="text-ui-sm text-muted-foreground">
            {BOT_CHANNELS_COPY.connected}
          </span>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="ml-auto"
          disabled={
            locked || pending || (!slack.enabled && !isValidHandle(handle))
          }
          onClick={() =>
            update.mutate(
              slack.enabled
                ? { installKey: slack.installKey, enabled: false, handle: null }
                : { installKey: slack.installKey, enabled: true, handle },
            )
          }
        >
          {slack.enabled
            ? BOT_CHANNELS_COPY.disconnect
            : BOT_CHANNELS_COPY.connect}
          {pending ? (
            <AgentSpinningDots
              className="ml-1"
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </Button>
      </div>
      {refusal !== null && refusal !== "handle_taken" ? (
        <p className="text-ui-xs text-muted-foreground">
          {SLACK_REFUSAL_COPY[refusal]}
        </p>
      ) : null}
      {failedAction === null ? null : <ActionFailed action={failedAction} />}
      <HandleField
        text={form.handleText}
        taken={updateRefusal === "handle_taken" || form.handleTaken}
        disabled={locked || pending}
        onChange={(text) => {
          update.reset();
          form.setHandleText(text);
        }}
      />
      {slack.enabled ? <ChannelList form={form} locked={locked} /> : null}
    </div>
  );
}

function refusalOf(error: Error | null): SlackChannelRefusal | null {
  return error instanceof BotConnectorSettingsError &&
    error.failure.kind === "channel_refused"
    ? error.failure.code
    : null;
}

function HandleField(props: {
  readonly text: string;
  readonly taken: boolean;
  readonly disabled: boolean;
  readonly onChange: (text: string) => void;
}): ReactNode {
  const inputId = useId();
  const errorId = useId();
  const handle = handleOfInput(props.text);
  const invalid = props.taken || (handle.length > 0 && !isValidHandle(handle));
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
          aria-describedby={props.taken ? errorId : undefined}
          onChange={(event) => props.onChange(event.target.value)}
        />
      </InputGroup>
      {props.taken ? (
        <p id={errorId} className="text-ui-xs text-destructive">
          {SLACK_REFUSAL_COPY.handle_taken}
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
        <Command variant="embedded" selection="flat">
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
