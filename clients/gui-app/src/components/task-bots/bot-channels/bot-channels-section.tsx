import { useId, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Plus, X } from "lucide-react";
import { connectorBotWhoCanMessageSchema } from "@traycer/protocol/environment/connector-bot-audience";
import type {
  BotChannel,
  BotChannelProvider,
  ConnectedBotChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  AUDIENCE_LABELS,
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
import {
  hasInstalledRow,
  type BotChannelsForm,
  type SlackChannelRow,
} from "@/components/task-bots/bot-channels/use-bot-channels-form";
import { SlackMark } from "@/components/icons/slack-mark";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useChannelScopeOptionsQuery,
  type ChannelScopeGroup,
} from "@/hooks/bot-connectors/use-channel-scope-options-query";
import { BotEditorOverlay } from "../bot-editor-overlay";
import { useRenamedBotMentionsQuery } from "@/hooks/bot-connectors/use-renamed-bot-mentions-query";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { connectorMentionText } from "@traycer/protocol/environment/connector-mention-text";
import { MentionPanel, MentionTokens } from "./mention-panel";
import type { BotMentionsForm } from "./use-bot-mentions";
import type { MentionProvider } from "./mention-model";
import { ChannelSubmenu } from "./channel-submenu";
import {
  SlackAppChannel,
  type BotChannelConnectOptions,
} from "./slack-app-channel";
import { TelegramChannel } from "./telegram-channel";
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

function ChannelTitle(props: {
  readonly provider: BotChannelProvider | MentionProvider;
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

function HandleField(props: {
  readonly text: string;
  readonly taken: boolean;
  readonly disabled: boolean;
  readonly descriptionId: string;
  readonly onChange: (text: string) => void;
}): ReactNode {
  const inputId = useId();
  const hints = slackHandleFieldHints(props);
  const { invalid, formatHint, showFormatHint } = hints;
  const handle = handleOfInput(props.text);
  const described =
    props.taken || showFormatHint ? props.descriptionId : undefined;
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
  const { selection } = row;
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
          const parsed = connectorBotWhoCanMessageSchema.safeParse(next);
          if (parsed.success) form.setAudience(parsed.data);
        }}
      >
        <SelectTrigger aria-labelledby={labelId} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {form.audienceChoices.map((audience) => (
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

type ChatInstall = Extract<
  ConnectedBotChannel,
  { provider: "discord" | "teams" }
>;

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

function selected(
  entry: ChatInstall,
  form: BotChannelsForm,
  group: ChannelScopeGroup,
  key: string,
): boolean {
  const edit = form.installs[entry.provider];
  if (edit === undefined)
    return entry.enabled && group.selectedScopeKey === key;
  return (
    "scopeKey" in edit &&
    edit.scopeKey === key &&
    (edit.provider === "discord" || edit.teamKey === group.team?.key)
  );
}

function ScopedDestination(props: {
  readonly form: BotChannelsForm;
  readonly entry: ChatInstall;
}): ReactNode {
  const { entry, form } = props;
  const options = useChannelScopeOptionsQuery(form.bot, {
    provider: entry.provider,
    installKey: entry.installKey,
    open: true,
  });
  if (options.isSuccess)
    for (const group of options.data) {
      const match = group.channels.find((option) =>
        selected(entry, form, group, option.key),
      );
      if (match !== undefined)
        return group.team === null
          ? `#${match.label}`
          : `${group.team.label} › ${match.label}`;
    }
  return "Connected";
}

function ScopedPicker(props: {
  readonly form: BotChannelsForm;
  readonly entry: ChatInstall;
  readonly locked: boolean;
}): ReactNode {
  const { entry, form, locked } = props;
  const { provider, installKey } = entry;
  const [filter, setFilter] = useState("");
  const options = useChannelScopeOptionsQuery(form.bot, {
    provider,
    installKey,
    open: true,
  });
  const groups = options.isSuccess ? options.data : [];
  return (
    <>
      <Input
        aria-label="Search channels"
        placeholder="Search channels"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      {options.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {options.isError || groups.some((group) => group.failed) ? (
        <LoadFailed
          fetching={options.isFetching}
          onRetry={() => void options.refetch()}
        />
      ) : null}
      {groups.map((group) => (
        <div
          key={group.team?.key ?? provider}
          className="flex min-w-0 flex-col gap-2"
        >
          <span className="truncate text-ui-xs font-medium text-muted-foreground">
            {group.team?.label ?? "Channels"}
          </span>
          {group.channels
            .filter((channel) =>
              channel.label.toLowerCase().includes(filter.trim().toLowerCase()),
            )
            .map((channel) => {
              const checked = selected(entry, form, group, channel.key);
              return (
                <label
                  key={channel.key}
                  className="flex min-w-0 items-center gap-2 py-1"
                >
                  <Checkbox
                    checked={checked}
                    disabled={locked}
                    onCheckedChange={(value) => {
                      if (value !== true) {
                        form.setInstall(entry, {
                          provider,
                          installKey,
                          enabled: false,
                        });
                        return;
                      }
                      if (
                        entry.enabled &&
                        group.selectedScopeKey === channel.key
                      ) {
                        form.setInstall(entry, null);
                        return;
                      }
                      if (provider === "discord")
                        form.setInstall(entry, {
                          provider,
                          installKey,
                          scopeKey: channel.key,
                          enabled: true,
                        });
                      else if (group.team !== null)
                        form.setInstall(entry, {
                          provider,
                          installKey,
                          scopeKey: channel.key,
                          teamKey: group.team.key,
                          enabled: true,
                        });
                    }}
                  />
                  <span className="truncate">{channel.label}</span>
                </label>
              );
            })}
        </div>
      ))}
    </>
  );
}

function SlackPicker(props: {
  readonly entry: Extract<ConnectedBotChannel, { provider: "slack" }>;
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  readonly removeLocked: boolean;
  readonly onRules: ((id: string) => void) | null;
}): ReactNode {
  const { form, locked } = props;
  const descriptionId = useId();
  const refusal = form.slackRefusal;
  const { onRules } = props;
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
      {!enabled(props.entry, form) ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={locked}
          onClick={() =>
            form.setInstall(props.entry, {
              provider: "slack",
              installKey: props.entry.installKey,
              enabled: true,
              handle: handleOfInput(form.handleText),
            })
          }
        >
          Add Slack
        </Button>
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
          <SlackChoices form={form} locked={locked} />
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
  const footer =
    row === undefined &&
    entry.provider !== "telegram" &&
    enabled(entry, form) ? (
      <RemoveService
        entry={entry}
        form={form}
        locked={removeLocked}
        close={close}
      />
    ) : null;
  if (!phone) {
    if (props.anchor === null) return null;
    return (
      <ChannelSubmenu
        anchor={props.anchor}
        name={connectorProviderLabel(entry.provider)}
        title={<ChannelTitle provider={entry.provider} />}
        onClose={close}
        footer={footer}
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
      <div className="flex flex-wrap items-center justify-end gap-2">
        {footer}
        <Button type="button" size="sm" onClick={back}>
          Done
        </Button>
      </div>
    </BotEditorOverlay>
  );
}

function DestinationTokens(props: {
  readonly form: BotChannelsForm;
  readonly entry: ConnectedBotChannel;
}): ReactNode {
  const { form, entry } = props;
  const destinationClass =
    "max-w-full truncate rounded-md bg-foreground/6 px-2 py-1 text-ui-xs text-muted-foreground";
  if (entry.provider === "slack")
    return form.rows.map((row) => (
      <span key={row.id} className={destinationClass}>
        #{slackLabel(form, row)}
      </span>
    ));
  return (
    <span className={destinationClass}>
      {entry.provider === "telegram" ? (
        `@${entry.handle.replace(/^@/u, "")}`
      ) : (
        <ScopedDestination entry={entry} form={form} />
      )}
    </span>
  );
}

interface ChannelSectionProps {
  readonly mentions?: BotMentionsForm;
  readonly profile?: string;
  readonly renamed?: boolean;
  readonly sandboxRemoved?: boolean;
  readonly form: BotChannelsForm;
  readonly disabled: boolean;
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

function offersNothing({ channels, slackApp }: BotChannelsForm): boolean {
  return !slackApp.own && channels.data?.length === 0;
}

export function BotChannelsSection(props: ChannelSectionProps): ReactNode {
  const { form, mentions } = props;
  const { channels } = form;
  useRenamedBotMentionsQuery(
    form.bot,
    !props.disabled &&
      mentions !== undefined &&
      mentions.installed.length > 0 &&
      !mentions.pending,
  );
  // The channels read draws the chat platforms only. Mentions draw from
  // their own reads, so a failed or pending channels read hides none of them.
  const chats = channels.isError ? null : (channels.data ?? null);
  const mentionPart =
    mentions !== undefined &&
    (mentions.services.length > 0 ||
      mentions.unavailable ||
      mentions.failed ||
      mentions.pending);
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

function ChannelHeading({
  installed,
  handle,
  mentions,
  profile,
}: {
  installed: readonly ConnectedBotChannel[];
  handle: string;
  mentions: BotMentionsForm | undefined;
  profile: string;
}) {
  return (
    <>
      {" "}
      {installed.some((item) => item.provider !== "telegram") &&
      handle !== "" ? (
        <p className="text-ui-xs text-muted-foreground wrap-anywhere">
          Chat apps:{" "}
          <span className="font-medium text-foreground">@{handle}</span>
        </p>
      ) : null}
      {mentions?.installed.length ? (
        <p className="text-ui-xs text-muted-foreground wrap-anywhere">
          Code and issues:{" "}
          <span className="font-medium text-foreground">
            {connectorMentionText(profile)}
          </span>
        </p>
      ) : null}
    </>
  );
}
function MentionStatus({
  mentions,
  locked,
  sandboxRemoved,
}: {
  mentions: BotMentionsForm | undefined;
  locked: boolean;
  sandboxRemoved: boolean;
}) {
  return (
    <>
      {" "}
      {sandboxRemoved ? <SandboxRemovedLine /> : null}
      {mentions?.failed && !(sandboxRemoved && mentions.notFound) ? (
        <LoadFailed fetching={mentions.pending} onRetry={mentions.retry} />
      ) : null}
      {mentions?.pending ? (
        <span role="status" className="text-ui-xs text-muted-foreground">
          Loading mentions…
        </span>
      ) : null}
      {mentions?.unavailable && !mentions.pending && !mentions.failed ? (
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
function mentionRowProps(props: ChannelSectionProps, locked: boolean) {
  const { form, mentions } = props;
  return {
    bot: form.bot,
    profile: props.profile ?? "",
    renamed: props.renamed === true,
    locked: locked || !!mentions?.pending || !!mentions?.names.pending,
  };
}
function AddChannelButton(props: {
  readonly form: BotChannelsForm;
  readonly installed: readonly ConnectedBotChannel[];
  readonly locked: boolean;
  readonly setAnchor: (element: HTMLButtonElement | null) => void;
  readonly onPress: () => void;
  readonly shown: boolean;
}): ReactNode {
  const { panel } = props.form;
  if (!props.shown) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-start"
      disabled={props.locked}
      ref={
        panel !== null &&
        !props.installed.some((item) => item.provider === panel)
          ? props.setAnchor
          : undefined
      }
      data-check-mention=""
      aria-expanded={panel === "add"}
      onClick={props.onPress}
    >
      <Plus aria-hidden />
      Add channel
    </Button>
  );
}
function offersShown(
  chatsRead: boolean,
  mentions: BotMentionsForm | undefined,
  sandboxRemoved: boolean,
): boolean {
  return !sandboxRemoved && (chatsRead || (mentions?.services.length ?? 0) > 0);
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
function rowless(
  installed: readonly ConnectedBotChannel[],
  mentions: BotMentionsForm | undefined,
): boolean {
  return installed.length === 0 && !mentions?.installed.length;
}
function OwnSlackRow(
  props: Pick<ChannelSectionProps, "form" | "onConnect"> & {
    readonly locked: boolean;
    readonly shown: boolean;
  },
): ReactNode {
  const { form, locked, onConnect } = props;
  if (!props.shown) return null;
  return (
    <div className="flex min-w-0 items-center gap-3 p-3">
      <ChannelTitle provider="slack" />
      <SlackAppChannel
        slackApp={form.slackApp}
        locked={locked}
        onConnect={onConnect}
        onHandle={() => form.setPanel("slack")}
      />
    </div>
  );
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
  function setPanel(next: Parameters<BotChannelsForm["setPanel"]>[0]) {
    if (mentions) mentions.leave(() => form.setPanel(next));
    else form.setPanel(next);
  }
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [mentionAnchor, setMentionAnchor] = useState<HTMLButtonElement | null>(
    null,
  );
  const { sandboxRemoved, removeLocked, locked } = channelLocks(props);
  const canAdd = chatsRead && !sandboxRemoved;
  const installed = channels.filter((entry) =>
    hasInstalledRow(entry, form.installs),
  );
  const mentionProps = mentionRowProps(props, locked);
  const active = channels.find((entry) => entry.provider === panel);
  const handle = handleOfInput(form.handleText);
  const picker = (
    <ChannelPicker
      {...props}
      installed={installed}
      setAnchor={setAnchor}
      locked={locked}
    />
  );
  const ownSlack = chatsRead && ownSlackShown(form, sandboxRemoved);
  const offers = offersShown(chatsRead, mentions, sandboxRemoved) ? (
    <>
      <h2 className="text-ui-sm font-medium">Reach this bot on</h2>
      {picker}
    </>
  ) : null;
  return (
    <section
      aria-label={BOT_CHANNELS_COPY.section}
      className="flex min-w-0 flex-col gap-3"
    >
      <UnavailableChannels form={form} disabled={props.disabled} />
      {chatsRead ? null : <ChannelsReadStatus channels={form.channels} />}
      <MentionStatus
        mentions={mentions}
        locked={removeLocked}
        sandboxRemoved={sandboxRemoved}
      />
      {!ownSlack && rowless(installed, mentions) ? (
        offers
      ) : (
        <>
          <ChannelHeading
            installed={installed}
            handle={handle}
            mentions={mentions}
            profile={mentionProps.profile}
          />
          <div className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60">
            <OwnSlackRow
              shown={ownSlack}
              form={form}
              locked={removeLocked}
              onConnect={props.onConnect}
            />
            {installed.map((entry) => (
              <button
                key={entry.provider}
                type="button"
                data-check-mention=""
                className="flex min-w-0 items-center gap-3 rounded-lg p-3 text-left hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-foreground/6"
                aria-label={connectorProviderLabel(entry.provider)}
                aria-current={panel === entry.provider}
                aria-expanded={panel === entry.provider}
                ref={panel === entry.provider ? setAnchor : undefined}
                disabled={props.disabled || slackBlocked(form, entry.provider)}
                onClick={() =>
                  setPanel(panel === entry.provider ? null : entry.provider)
                }
              >
                <ChannelTitle provider={entry.provider} />
                <span className="flex min-w-0 flex-1 flex-wrap justify-end gap-1">
                  <DestinationTokens entry={entry} form={form} />
                </span>
                <ChevronRight
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
              </button>
            ))}
            {mentions?.installed.map((service) => {
              const expanded = mentions.active === service;
              return (
                <button
                  key={service.provider}
                  type="button"
                  data-check-mention=""
                  className="flex min-w-0 items-center gap-3 rounded-lg p-3 text-left hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-foreground/6"
                  aria-label={connectorProviderLabel(service.provider)}
                  aria-expanded={expanded}
                  aria-current={expanded}
                  ref={expanded ? setMentionAnchor : undefined}
                  disabled={props.disabled}
                  onClick={() =>
                    mentions.leave(() => {
                      form.setPanel(null);
                      if (!expanded) mentions.show(service);
                    })
                  }
                >
                  <ChannelTitle provider={service.provider} />
                  <span className="flex min-w-0 flex-1 flex-wrap justify-end gap-1">
                    <MentionTokens
                      {...mentionProps}
                      form={mentions}
                      service={service}
                    />
                  </span>
                  <ChevronRight
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                </button>
              );
            })}
          </div>
          {canAdd ? (
            <AddChannelButton
              shown={offersShown(channels.length > 0, mentions, sandboxRemoved)}
              form={form}
              installed={installed}
              locked={locked}
              setAnchor={setAnchor}
              onPress={() => setPanel(panel === "add" ? null : "add")}
            />
          ) : null}
        </>
      )}
      {mentions?.active ? (
        <MentionPanel
          {...mentionProps}
          key={mentions.active.identity}
          removeLocked={mentionRowProps(props, removeLocked).locked}
          form={mentions}
          service={mentions.active}
          anchor={mentionAnchor}
          title={<ChannelTitle provider={mentions.active.provider} />}
        />
      ) : null}
      {chatsRead ? <AudienceField form={form} locked={locked} /> : null}
      {canAdd && panel === "add" ? (
        <AddChannelPicker anchor={anchor} onClose={() => setPanel(null)}>
          {picker}
        </AddChannelPicker>
      ) : null}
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

function AddChannelPicker(props: {
  readonly anchor: HTMLElement | null;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  if (useBotEditorSheet())
    return (
      <BotEditorOverlay title="Add channel" onClose={props.onClose}>
        <div className="min-h-0 overflow-y-auto">{props.children}</div>
      </BotEditorOverlay>
    );
  if (props.anchor === null) return null;
  return (
    <ChannelSubmenu
      anchor={props.anchor}
      name="Add channel"
      title="Add channel"
      onClose={props.onClose}
      footer={null}
    >
      {props.children}
    </ChannelSubmenu>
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
  removeLocked,
}: {
  readonly form: BotChannelsForm;
  readonly locked: boolean;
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
              locked ||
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
            locked={locked}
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
        ref={editing ? focusHandle : undefined}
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

function RemoveService({
  entry,
  form,
  locked,
  close,
}: {
  readonly entry: BotChannel;
  readonly form: BotChannelsForm;
  readonly locked: boolean;
  readonly close: () => void;
}): ReactNode {
  const remove = (): void => {
    if (entry.state !== "connected") return;
    const { provider, installKey } = entry;
    form.setInstall(
      entry,
      provider === "slack"
        ? { provider, installKey, enabled: false, handle: null }
        : { provider, installKey, enabled: false },
    );
    close();
  };
  return (
    <Button
      type="button"
      size="sm"
      className="mr-auto"
      variant="destructive-ghost"
      disabled={locked}
      onClick={remove}
    >
      Remove {connectorProviderLabel(entry.provider)}
    </Button>
  );
}

function ChannelPicker(
  props: ChannelSectionProps & {
    readonly channels: readonly BotChannel[];
    readonly installed: readonly ConnectedBotChannel[];
    readonly setAnchor: (element: HTMLButtonElement | null) => void;
    readonly locked: boolean;
  },
): ReactNode {
  const { form, installed, channels, setAnchor, locked } = props;
  const { panel, setPanel } = form;
  return (
    <div
      className={cn("grid min-w-0 gap-2", panel !== "add" && "sm:grid-cols-2")}
    >
      {channels.map((entry) => {
        const { provider } = entry;
        const name = connectorProviderLabel(provider);
        const setup =
          entry.state === "not_connected" && provider !== "telegram";
        return (
          <div
            key={provider}
            className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/60 p-2"
          >
            {setup ? (
              <>
                <ChannelTitle provider={provider} />
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-label={`Connect ${name}`}
                  disabled={locked}
                  onClick={() => {
                    props.onConnect(
                      provider,
                      () => setPanel(provider),
                      undefined,
                    );
                  }}
                >
                  {BOT_CHANNELS_COPY.connect}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full justify-between"
                aria-label={name}
                ref={panel === provider ? setAnchor : undefined}
                aria-expanded={panel === provider}
                disabled={locked || slackBlocked(form, provider)}
                onClick={() => setPanel(panel === provider ? null : provider)}
              >
                <ChannelTitle provider={provider} />
                {installed.some((item) => item.provider === provider) ? (
                  <span className="text-ui-xs text-muted-foreground">
                    Added
                  </span>
                ) : (
                  <Plus aria-hidden />
                )}
              </Button>
            )}
          </div>
        );
      })}
      {props.mentions?.services.map((service) => {
        const { provider, choice } = service;
        const name = connectorProviderLabel(provider);
        const addedLabel = choice?.state === "removed" ? "Add" : "Added";
        const label = choice === null ? "Connect" : addedLabel;
        return (
          <div
            key={provider}
            className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/60 p-2"
          >
            <ChannelTitle provider={provider} />
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-label={label + " " + name}
              disabled={locked || label === "Added" || props.mentions?.pending}
              onClick={() => {
                setPanel(null);
                if (choice === null)
                  props.onConnect(
                    provider,
                    () => props.mentions?.connected(provider),
                    undefined,
                  );
                else props.mentions?.choose(service, "everywhere", [], null);
              }}
            >
              {label}
            </Button>
          </div>
        );
      })}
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
  if (entry.state !== "connected") return null;
  if (entry.provider !== "slack")
    return <ScopedPicker entry={entry} form={form} locked={locked} />;
  if (row === undefined)
    return (
      <SlackPicker
        entry={entry}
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
