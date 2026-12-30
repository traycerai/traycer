import { ATTEMPT_TONES } from "../attempt-tones";
import { useState, type ReactNode } from "react";
import { ArrowUpRight, Copy, Pencil, Trash2, X } from "lucide-react";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import {
  AttemptWaysOn,
  CopyMessageButton,
  ReturnCodeEntry,
} from "@/components/settings/environment/connector-attempt";
import {
  attemptPhase,
  attemptStatus,
} from "@/components/settings/environment/connector-attempt-status";
import { attemptFailure } from "@/components/settings/environment/connector-list-model";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import {
  canCancelReturn,
  dismissFailedReturn,
  returnActions,
  returnNotice,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { Button } from "@/components/ui/button";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenLink } from "@/lib/links/open-link";
import { useServiceListening } from "../listening/use-bot-listening";
import { BOT_CHANNELS_COPY } from "../bot-channels-copy";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
  type ServiceRowStatus,
} from "../service-row";
import { useServiceNameEditor } from "../service-name-dialog";
import { useCodeEntry } from "../use-slack-row";
import {
  gitlabBotLine,
  gitlabFailureLine,
  gitlabHandle,
  type GitlabBot,
  type GitlabView,
} from "./gitlab-channel-model";
import { GitlabNameDialog } from "./gitlab-name-dialog";
import { GitlabPanel, GitlabTriggersFailed } from "./gitlab-panel";
import { GitlabRemoveQuestion } from "./gitlab-remove-question";
import type { GitlabChannel } from "./use-gitlab-channel";
import { UnreadServiceRow } from "../unread-service-row";
import { useGitlabTriggers, type GitlabTriggers } from "./use-gitlab-triggers";

const GITLAB = "GitLab";

export interface GitlabRowProps {
  readonly channel: GitlabChannel;
  /** The bot's name in Traycer. */
  readonly name: string;
}

/** GitLab's row in a bot's Channels, or null while it has none. */
export function GitlabRow(props: GitlabRowProps): ReactNode {
  const { channel } = props;
  const { view, writes, removable } = channel;
  switch (view.kind) {
    case "none":
    case "loading":
    case "tile":
      return null;
    case "unread":
      if (channel.descriptorUnread)
        return (
          <UnreadServiceRow
            provider="gitlab"
            fetching={channel.reading}
            onRetry={channel.retryRead}
          />
        );
      return (
        <PlainRow
          tone="attention"
          text={BOT_CHANNELS_COPY.loadFailed}
          actions={<RetryRead channel={channel} />}
          end={null}
          below={null}
        />
      );
    case "old":
      return (
        <PlainRow tone="plain" text="" actions={null} end={null} below={null} />
      );
    case "attempt":
      return <AttemptRow view={view.attempt} channel={channel} />;
    case "refused":
      return (
        <PlainRow
          tone="attention"
          text={view.line}
          actions={<TryAgain channel={channel} onPress={channel.add} />}
          end={
            <CloseButton
              label={COPY.dismiss}
              disabled={false}
              onPress={channel.dismissRefusal}
            />
          }
          below={null}
        />
      );
    case "adding":
      return (
        <PlainRow
          tone="waiting"
          text="Adding to GitLab"
          actions={null}
          end={null}
          below={null}
        />
      );
    case "failed": {
      const { url } = view.failure;
      return (
        <PlainRow
          tone="attention"
          text={gitlabFailureLine(view.failure)}
          actions={
            url === null ? (
              <TryAgain channel={channel} onPress={channel.add} />
            ) : (
              <>
                <OpenGitlab url={url} />
                {channel.descriptorUnread ? (
                  <RetryRead channel={channel} />
                ) : null}
              </>
            )
          }
          end={
            <CloseButton
              label={COPY.dismiss}
              disabled={
                channel.descriptorUnread || !removable || writes.holder !== null
              }
              onPress={() => void writes.write({ op: "remove" })}
            />
          }
          below={null}
        />
      );
    }
    case "on":
      return <BotRow {...props} view={view} />;
  }
}

/** GitLab's row while the bot isn't on it, so it opens nothing. */
function PlainRow(
  props: ServiceRowStatus & {
    readonly actions: ReactNode;
    readonly end: ReactNode;
    readonly below: ReactNode;
  },
): ReactNode {
  const { text, tone, actions, end, below } = props;
  const phone = useBotEditorSheet();
  const phoneActions =
    phone && actions !== null ? (
      <div className="flex flex-wrap gap-2 empty:hidden">{actions}</div>
    ) : null;
  return (
    <ServiceRow
      provider="gitlab"
      status={{ text, tone }}
      menu={null}
      below={
        phoneActions !== null || below !== null ? (
          <div className="flex min-w-0 flex-col gap-2 empty:hidden">
            {phoneActions}
            {below}
          </div>
        ) : null
      }
    >
      <div className="flex items-center gap-1.5 empty:hidden">
        {phone ? null : actions}
        {end}
      </div>
    </ServiceRow>
  );
}

function RetryRead({
  channel,
}: {
  readonly channel: GitlabChannel;
}): ReactNode {
  return (
    <ServiceRowButton
      quiet={false}
      disabled={channel.reading}
      onClick={channel.retryRead}
    >
      {BOT_CHANNELS_COPY.retry}
    </ServiceRowButton>
  );
}

function TryAgain(props: {
  readonly channel: GitlabChannel;
  readonly onPress: (() => void) | null;
}): ReactNode {
  const { channel, onPress } = props;
  if (channel.descriptorUnread) return <RetryRead channel={channel} />;
  return (
    <ServiceRowButton
      quiet={false}
      disabled={onPress === null}
      onClick={() => onPress?.()}
    >
      {COPY.tryAgain}
    </ServiceRowButton>
  );
}

function OpenGitlab(props: { readonly url: string }): ReactNode {
  const openLink = useOpenLink();
  return (
    <ServiceRowButton
      quiet={false}
      onClick={() => void openLink(props.url, "service", null)}
    >
      Open GitLab
      <ArrowUpRight aria-hidden />
    </ServiceRowButton>
  );
}

function CloseButton(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <Button
      type="button"
      variant="muted"
      size={phone ? "icon-sm-touch" : "icon"}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      <X aria-hidden />
    </Button>
  );
}

function FailedAttemptRow(props: {
  readonly view: ReturnView;
  readonly channel: GitlabChannel;
}): ReactNode {
  const { view } = props;
  const failure = attemptFailure(view, {
    catalogueId: "gitlab",
    name: GITLAB,
    environment: props.channel.environment,
    connectorsUrl: null,
  });
  return (
    <PlainRow
      tone="attention"
      text={failure.line}
      actions={
        failure.message === null && !failure.retry ? null : (
          <>
            {failure.message === null ? null : (
              <CopyMessageButton
                look="row"
                message={failure.message}
                shown={false}
                label={COPY.copyMessage}
                describedBy={undefined}
              />
            )}
            {failure.retry ? (
              <TryAgain
                channel={props.channel}
                onPress={returnActions(view).again}
              />
            ) : null}
          </>
        )
      }
      end={
        <CloseButton
          label={COPY.dismiss}
          disabled={false}
          onPress={() => dismissFailedReturn(view)}
        />
      }
      below={null}
    />
  );
}

function attemptBelow(
  codeView: ReturnView | null,
  onCloseCode: (() => void) | null,
  notice: string | null,
): ReactNode {
  if (codeView !== null)
    return (
      <ReturnCodeEntry
        look="row"
        view={codeView}
        name={GITLAB}
        onBack={onCloseCode}
        locked={false}
      />
    );
  if (notice === null) return null;
  return (
    <div role="alert">
      <ConnectorLine tone="failed">{notice}</ConnectorLine>
    </div>
  );
}

function AttemptRow(props: {
  readonly view: ReturnView;
  readonly channel: GitlabChannel;
}): ReactNode {
  const { view } = props;
  const code = useCodeEntry(view);
  const phase = attemptPhase(view);
  if (phase === "failed") return <FailedAttemptRow {...props} />;
  const status = attemptStatus(view, phase, GITLAB, COPY.waiting(GITLAB));
  const notice = code.view === null ? returnNotice(view) : null;
  const showCancel =
    phase !== "connecting" &&
    phase !== "choosing" &&
    phase !== "cancel-failed" &&
    !(phase === "checking" && view.state.kind === "rereading");
  const cancelDisabled =
    phase === "cancelling" || (phase === "checking" && !canCancelReturn(view));
  return (
    <PlainRow
      tone={status.tone === "failed" ? "attention" : ATTEMPT_TONES[status.tone]}
      text={status.line}
      actions={
        !code.asked ? (
          <AttemptWaysOn
            look="row"
            view={view}
            onEnterCode={code.open}
            onCopyRequest={null}
            onCancel={returnActions(view).cancel}
            locked={false}
            cancelLocked={false}
          />
        ) : null
      }
      end={
        showCancel ? (
          <CloseButton
            label={COPY.cancel}
            disabled={cancelDisabled}
            onPress={returnActions(view).cancel}
          />
        ) : null
      }
      below={attemptBelow(code.view, code.close, notice)}
    />
  );
}

function BotRow(
  props: GitlabRowProps & {
    readonly view: Extract<GitlabView, { readonly kind: "on" }>;
  },
): ReactNode {
  const { channel, view } = props;
  const { connection, bot } = view;
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const triggers = useGitlabTriggers(channel.bot, connection);
  const editor = useServiceNameEditor({
    bot: channel.bot,
    provider: "gitlab",
    installKey:
      channel.editable && bot.version !== null
        ? (connection?.installKey ?? null)
        : null,
    disabled: channel.writes.holder !== null,
    onConnect: channel.openConnectors,
  });
  const { pause } = useServiceListening({
    bot: channel.bot,
    provider: "gitlab",
    installKey: null,
    connected: true,
    locked: !channel.editable || channel.writes.holder !== null,
  });
  return (
    <>
      <ServiceRow
        provider="gitlab"
        menu={{
          pause,
          expanded: open,
          disabled: false,
          setAnchor,
          onPress: () => setOpen(!open),
        }}
        below={
          open || triggers.read !== "failed" ? null : (
            <GitlabTriggersFailed triggers={triggers} />
          )
        }
        status={
          editor.pending ??
          gitlabBotLine(connection, bot, triggers.rows, channel.hostTooOld)
        }
      >
        <BotMenu
          channel={channel}
          nameActions={editor.unsupported ? null : editor.actions}
          bot={bot}
          name={props.name}
          triggers={triggers}
        />
      </ServiceRow>
      {editor.dialog}
      {open ? (
        <GitlabPanel
          channel={channel}
          connection={connection}
          bot={bot}
          name={props.name}
          triggers={triggers}
          anchor={anchor}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function BotMenu(props: {
  /** Only an older server needs the original GitLab dialog. */
  readonly nameActions: readonly ServiceRowAction[] | null;
  readonly channel: GitlabChannel;
  readonly bot: GitlabBot;
  readonly name: string;
  readonly triggers: GitlabTriggers;
}): ReactNode {
  const { channel, bot } = props;
  const { writes, editable, removable } = channel;
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const [asked, setAsked] = useState<"name" | "remove" | null>(null);
  const handle = gitlabHandle(bot);
  const { copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  const item = { external: false, destructive: false, disabled: false };
  const actions: ServiceRowAction[] = [
    ...(handle === null
      ? []
      : [
          {
            ...item,
            icon: Copy,
            label: `Copy ${handle}`,
            onSelect: () => copy(handle),
          },
        ]),
    ...(props.nameActions ??
      (editable && bot.version !== null
        ? [
            {
              ...item,
              icon: Pencil,
              label: "Change name",
              changesName: true,
              onSelect: () => setAsked("name"),
            },
          ]
        : [])),
    ...(removable
      ? [
          {
            ...item,
            icon: Trash2,
            label: "Remove from GitLab",
            destructive: true,
            asksRemoval: true,
            onSelect: () => setAsked("remove"),
          },
        ]
      : []),
  ];
  return (
    <>
      {actions.length === 0 ? null : (
        <ServiceRowActions
          provider="gitlab"
          handle={handle ?? ""}
          actions={actions}
          setButton={setOpener}
        />
      )}
      {asked === "name" && editable && bot.version !== null ? (
        <GitlabNameDialog
          bot={bot}
          version={bot.version}
          writes={writes}
          returnFocusTo={opener}
          onClose={() => setAsked(null)}
        />
      ) : null}
      <GitlabRemoveQuestion
        open={asked === "remove" && removable}
        writes={writes}
        bot={bot}
        name={props.name}
        triggers={props.triggers}
        returnFocusTo={opener}
        onClose={() => setAsked(null)}
      />
    </>
  );
}
