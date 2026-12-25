import type { ReactNode } from "react";
import { ArrowUpRight, Copy, Pencil, Trash2, X } from "lucide-react";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { GITHUB_BOT_COPY as COPY } from "@traycer/protocol/environment/connector-github-bot";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import type { GithubAccountAction } from "@traycer/protocol/environment/github-account-view";
import { CopyMessageButton } from "@/components/settings/environment/connector-attempt";
import { Button } from "@/components/ui/button";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import type { ChannelRowMenu } from "../channel-row";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
  type ServiceRowStatus,
} from "../service-row";
import type { GithubDrawnRow } from "./github-bot-row-model";

export interface GithubBotRowActs {
  /** Copies one of the bot's addresses. */
  readonly copy: (address: string) => void;
  /** Null when the bot has a name of its own in each account. */
  readonly changeName: ((opener: HTMLElement | null) => void) | null;
  readonly remove: (opener: HTMLElement | null) => void;
  /** Reads the accounts again. */
  readonly retry: () => void;
  /** Connects the account a button is about. */
  readonly connect: () => void;
  /**
   * Gives up a request that hasn't connected an account. Null while something
   * else of GitHub's is under way.
   */
  readonly giveUp: ((linkId: string) => void) | null;
  /** Opens an account's page on GitHub. */
  readonly page: (linkId: string, url: string) => void;
}

/** Why the request for an account wasn't given up. */
export interface GithubGiveUpFailure {
  readonly linkId: string;
  readonly reason: string;
}

/** GitHub's row with its one button: beside the line, on a phone under it. */
export function GithubStatusRow(props: {
  readonly status: ServiceRowStatus;
  readonly menu: ChannelRowMenu | null;
  readonly button: ReactNode;
  /** What went wrong with the last press. */
  readonly notice: string | null;
  /** The row's end: its "⋯", or its ✕. */
  readonly children: ReactNode;
}): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <ServiceRow
      provider="github"
      status={props.status}
      menu={props.menu}
      below={
        <>
          {phone ? props.button : null}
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
  readonly addresses: readonly string[];
  readonly menu: ChannelRowMenu | null;
  readonly acts: GithubBotRowActs;
  /** The person may edit the bot. */
  readonly canEdit: boolean;
  /** The person may change the environment's connectors. */
  readonly canConnect: boolean;
  /** Its computer is gone: it can only be copied or removed. */
  readonly removalsOnly: boolean;
  readonly busy: boolean;
  readonly notGivenUp: GithubGiveUpFailure | null;
}): ReactNode {
  const { view, addresses, acts, canEdit, canConnect, removalsOnly, busy } =
    props;
  const answers = view.kind !== "stopped" || view.answers;
  const exit = canConnect && !removalsOnly ? rowExit(view) : null;
  return (
    <GithubStatusRow
      status={view.status}
      menu={answers ? props.menu : null}
      notice={reasonBeside(exit, props.notGivenUp)}
      button={
        !removalsOnly && (canConnect || view.kind === "unread") ? (
          <RowButton view={view} acts={acts} busy={busy} />
        ) : null
      }
    >
      {exit !== null ? (
        <GithubRowExit
          label={exit.label}
          disabled={busy || acts.giveUp === null}
          onPress={() => acts.giveUp?.(exit.linkId)}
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

/** The reason stands only beside the ✕ that can be pressed again. */
function reasonBeside(
  exit: RowExit | null,
  failure: GithubGiveUpFailure | null,
): string | null {
  return failure !== null && failure.linkId === exit?.linkId
    ? failure.reason
    : null;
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
        return <CopyMessageButton message={message} describedBy={undefined} />;
      return action === null ? null : (
        <AccountButton
          action={action}
          busy={busy}
          onPress={() =>
            action.kind === "open"
              ? acts.page(linkId, action.url)
              : acts.connect()
          }
        />
      );
    }
  }
}

/** Filled when it brings the account back by itself. */
function AccountButton(props: {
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
