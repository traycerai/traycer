import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { ArrowUpRight, Copy, Pencil, Trash2, X } from "lucide-react";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { GITHUB_BOT_COPY as COPY } from "@traycer/protocol/environment/connector-github-bot";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import type { GithubAccountAction } from "@traycer/protocol/environment/github-account-view";
import { CopyMessageButton } from "@/components/settings/environment/connector-attempt";
import { Button } from "@/components/ui/button";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { cn } from "@/lib/utils";
import { useServiceListening } from "../listening/use-bot-listening";
import type { ChannelRowMenu } from "../channel-row";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
  type ServiceRowStatus,
} from "../service-row";
import { rowOpens, type GithubDrawnRow } from "./github-bot-row-model";
import type { GithubPressFailure } from "./use-github-trip";

export interface GithubBotRowActs {
  /** Copies one of the bot's addresses. */
  readonly copy: (address: string) => void;
  /** Null when the bot has a name of its own in each account. */
  readonly changeName: ((opener: HTMLElement | null) => void) | null;
  readonly remove: (opener: HTMLElement | null) => void;
  /** Reads the accounts again. */
  readonly retry: () => void;
  /** Does what an account's own button says. */
  readonly connect: (linkId: string, action: GithubAccountAction) => void;
  /** Gives up a request that hasn't connected an account. Null while it can't. */
  readonly giveUp: ((linkId: string) => void) | null;
  /** Opens an account's page on GitHub. */
  readonly page: (linkId: string, url: string) => void;
}

/** GitHub's row with its one button: beside the line, on a phone under it. */
export function GithubStatusRow(props: {
  readonly status: ServiceRowStatus;
  readonly pause?: ServicePause | null;
  readonly menu: ChannelRowMenu | null;
  readonly button: ReactNode;
  /** What went wrong with the last press. */
  readonly notice: string | null;
  /** A form under the line and any buttons. */
  readonly form: ReactNode;
  /** The row's end: its "⋯", or its ✕. */
  readonly children: ReactNode;
}): ReactNode {
  const phone = useBotEditorSheet();
  const gap = props.form !== null && "mb-2";
  return (
    <ServiceRow
      provider="github"
      status={props.status}
      pause={props.pause}
      menu={props.menu}
      below={
        <>
          {phone ? (
            <div className={cn("flex flex-wrap gap-2 empty:hidden", gap)}>
              {props.button}
            </div>
          ) : null}
          {props.form}
          {props.notice === null ? null : (
            <p role="alert" className="text-ui-xs text-destructive">
              {props.notice}
            </p>
          )}
        </>
      }
    >
      {phone ? null : props.button}
      {props.children}
    </ServiceRow>
  );
}

/** GitHub's row for a bot that is there, while nothing is being connected. */
export function GithubBotRow(props: {
  readonly view: GithubDrawnRow;
  readonly bot: ConnectorBotKey;
  readonly addresses: readonly string[];
  readonly menu: ChannelRowMenu | null;
  readonly acts: GithubBotRowActs;
  /** The person may edit the bot. */
  readonly canEdit: boolean;
  /** The person can connect GitHub in this row. */
  readonly canConnect: boolean;
  /** Its computer is gone: it can only be copied or removed. */
  readonly removalsOnly: boolean;
  readonly busy: boolean;
  /** An account is being connected: no other button may start. */
  readonly connecting: boolean;
  readonly failure: GithubPressFailure | null;
}): ReactNode {
  const { view, addresses, acts, canEdit, removalsOnly, busy } = props;
  const answers = rowOpens(view);
  const { pause } = useServiceListening({
    bot: props.bot,
    provider: "github",
    installKey: null,
    connected: answers,
    locked: busy || !canEdit || removalsOnly,
  });
  const presses = props.canConnect;
  const { giveUp } = acts;
  const exit = giveUp === null ? null : rowExit(view);
  return (
    <GithubStatusRow
      status={view.status}
      pause={pause}
      menu={answers ? props.menu : null}
      notice={presses ? reasonBeside(view, exit, props.failure) : null}
      form={null}
      button={
        presses || (!removalsOnly && view.kind === "unread") ? (
          <RowButton
            view={view}
            acts={acts}
            busy={busy}
            connecting={props.connecting}
          />
        ) : null
      }
    >
      {giveUp !== null && exit !== null ? (
        <GithubRowExit
          label={exit.label}
          disabled={busy || props.connecting}
          onPress={() => giveUp(exit.linkId)}
        />
      ) : (
        <ServiceRowActions
          provider="github"
          handle={addresses.join(", ")}
          actions={rowActions(addresses, acts, {
            canEdit,
            busy,
            renames: answers,
          })}
          setButton={undefined}
        />
      )}
    </GithubStatusRow>
  );
}

interface RowExit {
  readonly linkId: string;
  readonly label: string;
}

/** The ✕ of a row that only tells about a request, in place of its "⋯". */
function rowExit(view: GithubDrawnRow): RowExit | null {
  if (view.kind !== "stopped" || view.answers) return null;
  const { linkId, giveUp } = view.stopped;
  if (giveUp === null) return null;
  return {
    linkId,
    label:
      giveUp === "dismiss"
        ? CONNECTOR_LIST_COPY.dismiss
        : GITHUB_ACCOUNT_COPY.stopWaiting,
  };
}

/** The reason stands only beside the press that can be made again. */
function reasonBeside(
  view: GithubDrawnRow,
  exit: RowExit | null,
  failure: GithubPressFailure | null,
): string | null {
  if (failure === null || view.kind !== "stopped") return null;
  const { linkId, action } = view.stopped;
  const again = failure.press === "give-up" ? exit !== null : action !== null;
  return again && failure.linkId === linkId ? failure.reason : null;
}

function rowActions(
  addresses: readonly string[],
  acts: GithubBotRowActs,
  may: {
    readonly canEdit: boolean;
    readonly busy: boolean;
    /** A name can only be checked against an account that works. */
    readonly renames: boolean;
  },
): readonly ServiceRowAction[] {
  const disabled = !may.canEdit || may.busy;
  const { changeName } = acts;
  return [
    ...addresses.map((address) => ({
      icon: Copy,
      label: COPY.copyAddress(address),
      external: false,
      destructive: false,
      disabled: false,
      onSelect: () => acts.copy(address),
    })),
    ...(changeName !== null && may.renames
      ? [
          {
            icon: Pencil,
            label: COPY.changeName,
            changesName: true,
            external: false,
            destructive: false,
            disabled,
            onSelect: changeName,
          },
        ]
      : []),
    {
      icon: Trash2,
      label: COPY.removeFrom,
      external: false,
      destructive: true,
      asksRemoval: true,
      disabled,
      onSelect: acts.remove,
    },
  ];
}

/** The one thing the person can do about how the row stands. */
function RowButton(props: {
  readonly view: GithubDrawnRow;
  readonly acts: GithubBotRowActs;
  readonly busy: boolean;
  readonly connecting: boolean;
}): ReactNode {
  const { view, acts, busy } = props;
  switch (view.kind) {
    case "on":
      return null;
    case "unread":
      return (
        <ServiceRowButton quiet={false} disabled={busy} onClick={acts.retry}>
          {GITHUB_ACCOUNT_COPY.tryAgain}
        </ServiceRowButton>
      );
    case "gone": {
      const { manage } = view;
      return manage === null ? null : (
        <ServiceRowButton
          quiet={false}
          onClick={() => acts.page(manage.linkId, manage.url)}
        >
          {GITHUB_ACCOUNT_COPY.changeRepositories}
          <ArrowUpRight aria-hidden />
        </ServiceRowButton>
      );
    }
    case "stopped": {
      const { action, linkId, message } = view.stopped;
      if (message !== null)
        return (
          <CopyMessageButton
            look="row"
            shown={false}
            message={message}
            label={CONNECTOR_LIST_COPY.copyMessage}
            describedBy={undefined}
          />
        );
      return action === null ? null : (
        <AccountButton
          action={action}
          busy={busy || (props.connecting && action.kind !== "open")}
          onPress={() =>
            action.kind === "open"
              ? acts.page(linkId, action.url)
              : acts.connect(linkId, action)
          }
        />
      );
    }
  }
}

/** Filled when it brings the account back by itself. */
export function AccountButton(props: {
  readonly action: GithubAccountAction;
  readonly busy: boolean;
  readonly onPress: () => void;
}): ReactNode {
  const { kind, label } = props.action;
  const phone = useBotEditorSheet();
  const asks = kind === "open" || label === GITHUB_ACCOUNT_COPY.askAgain;
  const leaves = kind === "open" || label === GITHUB_ACCOUNT_COPY.signIn;
  return (
    <Button
      type="button"
      variant={asks ? "outline" : "default"}
      size={phone ? "touch" : "sm"}
      disabled={props.busy}
      onClick={props.onPress}
    >
      {label}
      {leaves ? <ArrowUpRight aria-hidden /> : null}
    </Button>
  );
}

/** The ✕ at the end of a row that can be given up. */
export function GithubRowExit(props: {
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
