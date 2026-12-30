import { useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Copy, Trash2, X } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import {
  AttemptWaysOn,
  ReturnCodeEntry,
} from "@/components/settings/environment/connector-attempt";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import type { ChannelRowMenu } from "./channel-row";
import { CopyRequestButton } from "./copy-request-button";
import { useServiceNameEditor } from "./service-name-dialog";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
} from "./service-row";
import { slackRemovalLine, type SlackRowState } from "./slack-row-model";
import { useCodeEntry, type SlackRow } from "./use-slack-row";

interface SlackRowProps {
  readonly slack: SlackRow;
  readonly state: SlackRowState;
  /** The window or the chat holds every control. */
  readonly locked: boolean;
}

interface ServiceProps extends SlackRowProps {
  readonly bot: ConnectorBotKey;
  readonly connected: Extract<SlackAppState, { state: "connected" }> | null;
  /** Opens what the bot listens to there. */
  readonly menu: ChannelRowMenu | null;
  /** Holds "⋯" and ✕, which work on after the bot's sandbox is gone. */
  readonly removeLocked: boolean;
}

function useSlackName(props: ServiceProps) {
  const { state, slack, connected } = props;
  const editor = useServiceNameEditor({
    bot: props.bot,
    provider: "slack",
    installKey:
      state.menu === "in_slack" ? (connected?.installKey ?? null) : null,
    disabled: props.locked || slack.busy || slack.statusUnread,
    onConnect: () => slack.press("connect_again"),
  });
  // Only older servers need the optimistic title while Slack catches up.
  const handle =
    connected && !editor.unsupported ? `@${connected.name}` : slack.handle;
  const status =
    state.status.text === slack.handle
      ? { ...state.status, text: handle }
      : state.status;
  return { editor, handle, status: editor.pending ?? status };
}

/** Slack among a bot's channels. */
export function SlackServiceRow(props: ServiceProps): ReactNode {
  const { state } = props;
  const { editor, handle, status } = useSlackName(props);
  const phone = useBotEditorSheet();
  // An open trip's "Having trouble?" leaves the line no room beside them all.
  // It stays beside ✕ itself, since moving it would close its open menu.
  const under = phone || (state.attempt !== null && state.buttons.length > 0);
  const code = useCodeEntry(state.attempt);
  const buttons = (
    <>
      {props.slack.statusUnread ? (
        <ServiceRowButton
          quiet={false}
          disabled={props.slack.statusFetching}
          onClick={props.slack.retryStatus}
        >
          Retry
        </ServiceRowButton>
      ) : null}
      <SlackRowButtons {...props} />
    </>
  );
  const waysOn = (
    <SlackWaysOn
      {...props}
      onEnterCode={code.open}
      cancelLocked={props.removeLocked}
    />
  );
  const entry =
    code.view === null ? null : (
      <ReturnCodeEntry
        view={code.view}
        look="row"
        name="Slack"
        onBack={code.close}
        locked={props.locked}
      />
    );
  return (
    <ServiceRow
      provider="slack"
      status={status}
      menu={props.menu}
      below={
        <>
          {editor.refusal}
          {under && !code.asked ? (
            <div className="mb-2 flex flex-wrap items-center gap-2 last:mb-0 empty:hidden">
              {buttons}
              {phone ? waysOn : null}
            </div>
          ) : null}
          {entry}
        </>
      }
    >
      <div className="flex items-center gap-1.5 empty:hidden">
        {under || code.asked ? null : buttons}
        {phone || code.asked ? null : waysOn}
        <SlackRowEnd
          {...props}
          locked={props.removeLocked}
          handle={handle}
          rename={editor.actions}
        />
        {editor.dialog}
      </div>
    </ServiceRow>
  );
}

/** What can be done about the row's line, as words. */
export function SlackRowButtons({
  slack,
  state,
  locked,
}: SlackRowProps): ReactNode {
  const phone = useBotEditorSheet();
  const disabled = locked || slack.busy;
  return state.buttons.map(({ press, label, next, external }) =>
    press === "copy_request" ? (
      <CopyRequestButton
        key={press}
        text={slack.service?.requestText ?? ""}
        next={next}
        size={phone ? "touch" : "sm"}
      />
    ) : (
      <Button
        key={press}
        type="button"
        variant={next ? "default" : "outline"}
        size={phone ? "touch" : "sm"}
        disabled={press !== "open" && disabled}
        onClick={() => slack.press(press)}
      >
        {label}
        {external ? <ArrowUpRight aria-hidden /> : null}
      </Button>
    ),
  );
}

/** What can be done about the open trip to Slack's page. */
export function SlackWaysOn(props: {
  readonly slack: SlackRow;
  readonly state: SlackRowState;
  readonly onEnterCode: (() => void) | null;
  readonly locked: boolean;
  readonly cancelLocked: boolean;
}): ReactNode {
  const { attempt } = props.state;
  return attempt === null ? null : (
    <AttemptWaysOn
      view={attempt}
      look="row"
      onEnterCode={props.onEnterCode}
      onCopyRequest={null}
      onCancel={props.slack.leave}
      locked={props.locked}
      cancelLocked={props.cancelLocked}
    />
  );
}

/** The row's "⋯" and ✕. */
function SlackRowEnd({
  slack,
  state,
  locked,
  handle,
  rename,
}: SlackRowProps & {
  readonly handle: string;
  readonly rename: readonly ServiceRowAction[];
}): ReactNode {
  const phone = useBotEditorSheet();
  const [asking, setAsking] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const clipboard = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  const disabled = locked || slack.busy;
  const actions: readonly ServiceRowAction[] =
    state.menu === "in_slack"
      ? [
          {
            icon: Copy,
            label: `Copy ${handle}`,
            external: false,
            destructive: false,
            disabled: false,
            onSelect: () => clipboard.copy(handle),
          },
          ...rename,
          {
            icon: Trash2,
            label: "Remove from Slack",
            external: false,
            destructive: true,
            asksRemoval: true,
            disabled: disabled || slack.statusUnread || slack.statusFetching,
            onSelect: () => setAsking(true),
          },
        ]
      : [
          {
            icon: null,
            label: "It was turned down",
            external: false,
            destructive: false,
            disabled,
            onSelect: slack.turnedDown,
          },
        ];
  if (state.menu === null && state.leave === null) return null;
  return (
    <div ref={end} className="-mr-1.5 -ml-1 flex items-center">
      {state.menu === null ? null : (
        <ServiceRowActions
          provider="slack"
          handle={handle}
          actions={actions}
          setButton={undefined}
        />
      )}
      {state.leave === null ? null : (
        <Button
          type="button"
          variant="muted"
          size={phone ? "icon-sm-touch" : "icon"}
          aria-label={state.leave}
          disabled={disabled || !slack.canLeave}
          onClick={slack.leave}
        >
          <X aria-hidden />
        </Button>
      )}
      <ConfirmDestructiveDialog
        open={state.menu === "in_slack" && !slack.statusUnread && asking}
        onOpenChange={setAsking}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          end.current?.querySelector("button")?.focus();
        }}
        title={`Remove ${handle} from Slack?`}
        description={slackRemovalLine(slack.service)}
        cascadeSummary={null}
        blockedReason={slack.statusFetching ? "" : null}
        actionLabel="Remove"
        isPending={slack.busy}
        onConfirm={() => void slack.remove().then(() => setAsking(false))}
      />
    </div>
  );
}
