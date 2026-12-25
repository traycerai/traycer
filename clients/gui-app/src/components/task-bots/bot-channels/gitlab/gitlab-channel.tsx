import { useState, type ReactNode } from "react";
import { ArrowUpRight, Copy, Pencil, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import {
  AttemptActions,
  CopyMessageButton,
  ReturnCodeEntry,
  TroubleMenu,
} from "@/components/settings/environment/connector-attempt";
import {
  attemptPhase,
  attemptStatus,
} from "@/components/settings/environment/connector-attempt-status";
import { attemptFailure } from "@/components/settings/environment/connector-list-model";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import {
  dismissFailedReturn,
  returnActions,
  returnNotice,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import type { BotGitlabWrites } from "@/hooks/bot-connectors/use-bot-gitlab";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenLink } from "@/lib/links/open-link";
import { BOT_CHANNELS_COPY } from "../bot-channels-copy";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
  type ServiceRowStatus,
} from "../service-row";
import {
  gitlabBotLine,
  gitlabFailureLine,
  gitlabHandle,
  gitlabRemovalLine,
  type GitlabBot,
  type GitlabView,
} from "./gitlab-channel-model";
import { GitlabNameDialog } from "./gitlab-name-dialog";
import { GitlabPanel } from "./gitlab-panel";
import type { GitlabChannel } from "./use-gitlab-channel";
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
      return (
        <PlainRow tone="attention" text={BOT_CHANNELS_COPY.loadFailed}>
          <ServiceRowButton
            quiet={false}
            disabled={channel.reading}
            onClick={channel.retryRead}
          >
            {BOT_CHANNELS_COPY.retry}
          </ServiceRowButton>
        </PlainRow>
      );
    case "old":
      return (
        <PlainRow tone="plain" text="">
          {null}
        </PlainRow>
      );
    case "attempt":
      return (
        <AttemptRow view={view.attempt} environment={channel.environment} />
      );
    case "refused":
      return (
        <PlainRow tone="attention" text={view.line}>
          <TryAgain onPress={channel.add} />
          <CloseButton
            label={COPY.dismiss}
            disabled={false}
            onPress={channel.dismissRefusal}
          />
        </PlainRow>
      );
    case "adding":
      return (
        <PlainRow tone="waiting" text="Adding to GitLab">
          {null}
        </PlainRow>
      );
    case "failed": {
      const { url } = view.failure;
      return (
        <PlainRow tone="attention" text={gitlabFailureLine(view.failure)}>
          {url === null ? (
            <TryAgain onPress={channel.add} />
          ) : (
            <OpenGitlab url={url} />
          )}
          <CloseButton
            label={COPY.dismiss}
            disabled={!removable || writes.holder !== null}
            onPress={() => void writes.write({ op: "remove" })}
          />
        </PlainRow>
      );
    }
    case "on":
      return <BotRow {...props} view={view} />;
  }
}

/** GitLab's row while the bot isn't on it, so it opens nothing. */
function PlainRow(
  props: ServiceRowStatus & { readonly children: ReactNode },
): ReactNode {
  const { text, tone, children } = props;
  return (
    <ServiceRow provider="gitlab" status={{ text, tone }} menu={null}>
      {children}
    </ServiceRow>
  );
}

function TryAgain(props: { readonly onPress: (() => void) | null }): ReactNode {
  const { onPress } = props;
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
      onClick={() => void openLink(props.url, "auth", null)}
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
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-sm-touch"
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      <X aria-hidden />
    </Button>
  );
}

function AttemptRow(props: {
  readonly view: ReturnView;
  readonly environment: string | null;
}): ReactNode {
  const { view } = props;
  /** The approval whose code is being typed. The next one starts without. */
  const [typing, setTyping] = useState<number | null>(null);
  const phase = attemptPhase(view);
  if (phase === "failed") {
    const failure = attemptFailure(view, {
      catalogueId: "gitlab",
      name: GITLAB,
      environment: props.environment,
    });
    return (
      <PlainRow tone="attention" text={failure.line}>
        {failure.message === null ? null : (
          <CopyMessageButton
            message={failure.message}
            describedBy={undefined}
          />
        )}
        {failure.retry ? (
          <TryAgain onPress={returnActions(view).again} />
        ) : null}
        <CloseButton
          label={COPY.dismiss}
          disabled={false}
          onPress={() => dismissFailedReturn(view)}
        />
      </PlainRow>
    );
  }
  const waiting = phase === "waiting";
  const entering = waiting && typing === view.phase;
  const status = attemptStatus(view, phase, GITLAB, COPY.waiting(GITLAB));
  const notice = entering ? null : returnNotice(view);
  const enterCode = (): void => setTyping(view.phase);
  return (
    <div className="flex min-w-0 flex-col">
      <PlainRow
        tone={status.tone === "busy" ? "waiting" : "attention"}
        text={status.line}
      >
        {waiting ? (
          <>
            {entering ? null : (
              <TroubleMenu view={view} onEnterCode={enterCode} />
            )}
            <CloseButton
              label={COPY.cancel}
              disabled={false}
              onPress={returnActions(view).cancel}
            />
          </>
        ) : (
          <AttemptActions view={view} onEnterCode={enterCode} />
        )}
      </PlainRow>
      {entering ? (
        <div className="px-3 pb-3 sm:pl-16">
          <ReturnCodeEntry
            view={view}
            name={GITLAB}
            onBack={() => setTyping(null)}
          />
        </div>
      ) : null}
      {notice === null ? null : (
        <div role="alert" className="px-3 pb-3 sm:pl-16">
          <ConnectorLine tone="failed">{notice}</ConnectorLine>
        </div>
      )}
    </div>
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
  return (
    <>
      <ServiceRow
        provider="gitlab"
        menu={{
          expanded: open,
          disabled: false,
          setAnchor,
          onPress: () => setOpen(!open),
        }}
        status={gitlabBotLine(connection, bot, triggers.rows)}
      >
        <BotMenu
          channel={channel}
          bot={bot}
          name={props.name}
          triggers={triggers}
        />
      </ServiceRow>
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
  readonly channel: GitlabChannel;
  readonly bot: GitlabBot;
  readonly name: string;
  readonly triggers: GitlabTriggers;
}): ReactNode {
  const { channel, bot } = props;
  const { writes, editable, removable } = channel;
  const [menu, setMenu] = useState<HTMLElement | null>(null);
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
    ...(editable && bot.version !== null
      ? [
          {
            ...item,
            icon: Pencil,
            label: "Change name",
            onSelect: () => setAsked("name"),
          },
        ]
      : []),
    ...(removable
      ? [
          {
            ...item,
            icon: Trash2,
            label: "Remove from GitLab",
            destructive: true,
            onSelect: () => setAsked("remove"),
          },
        ]
      : []),
  ];
  const opener = menu?.querySelector("button") ?? null;
  return (
    <>
      <span ref={setMenu} className="contents">
        {actions.length === 0 ? null : (
          <ServiceRowActions
            provider="gitlab"
            handle={handle ?? ""}
            actions={actions}
          />
        )}
      </span>
      {asked === "name" && editable && bot.version !== null ? (
        <GitlabNameDialog
          bot={bot}
          version={bot.version}
          writes={writes}
          returnFocusTo={opener}
          onClose={() => setAsked(null)}
        />
      ) : null}
      <RemoveQuestion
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

function removalLine(bot: GitlabBot, triggers: GitlabTriggers): string | null {
  switch (triggers.read) {
    case "done":
      return gitlabRemovalLine(bot, triggers.rows.length);
    case "reading":
      return null;
    case "failed":
      return "Couldn't load Triggers.";
  }
}

/** Remove stops the bot's triggers, so it waits until they can be named. */
function RemoveQuestion(props: {
  readonly open: boolean;
  readonly writes: BotGitlabWrites;
  readonly bot: GitlabBot;
  readonly name: string;
  readonly triggers: GitlabTriggers;
  readonly returnFocusTo: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const { writes, triggers, onClose } = props;
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      returnFocusTo={props.returnFocusTo}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Remove ${props.name} from GitLab?`}
      description={removalLine(props.bot, triggers)}
      cascadeSummary={null}
      blockedReason={triggers.read === "done" ? null : ""}
      actionLabel="Remove"
      isPending={writes.holder === "remove"}
      onConfirm={() =>
        void writes.write({ op: "remove" }).then((failure) => {
          onClose();
          if (failure !== null) toast.error("Couldn't remove");
        })
      }
    >
      {triggers.read === "failed" ? (
        <div className="px-5 pb-5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={triggers.retryRead}
          >
            {BOT_CHANNELS_COPY.retry}
          </Button>
        </div>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}
