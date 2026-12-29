import { useState } from "react";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type { GithubAccountAction } from "@traycer/protocol/environment/github-account-view";
import { attemptInstalledAccount } from "@/components/settings/environment/connector-list-model";
import {
  dismissFailedReturn,
  returnActions,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { pressGithubAccountAction } from "@/components/settings/environment/github-account-press";
import { useGithubAccountPage } from "@/components/settings/environment/use-github-account-page";
import type { ConnectorServicesResult } from "@/hooks/environment/use-connector-services";
import {
  useGithubConnect,
  type GithubConnection,
  type GithubStarts,
} from "@/hooks/environment/use-github-connect";
import type {
  GithubDirectConnect,
  GithubListAsker,
} from "@/stores/settings/github-accounts-store";

/** What GitHub is being connected with, or how that ended. */
export type GithubTrip =
  /** To the browser, open or failed. */
  | { readonly kind: "attempt"; readonly view: ReturnView }
  /** Without a browser, on its way or refused. */
  | { readonly kind: "connect"; readonly connect: GithubDirectConnect }
  /** The list of accounts is open. */
  | { readonly kind: "choosing" }
  /** It never began. */
  | { readonly kind: "refused"; readonly line: string };

/** Why the last press on an account came to nothing. */
export interface GithubPressFailure {
  readonly press: "account" | "give-up";
  readonly linkId: string;
  readonly reason: string;
}

/** The last press here. What it began knows it by `asker`. */
type GithubPress =
  /** The tile. */
  | { readonly kind: "add"; readonly asker: GithubListAsker }
  /** An account's own button. */
  | {
      readonly kind: "account";
      readonly linkId: string;
      readonly asker: GithubListAsker;
    }
  /** The ✕ of a request to an owner, which begins nothing. */
  | { readonly kind: "give-up"; readonly linkId: string };

export interface GithubTrips {
  readonly connection: GithubConnection;
  /** Null while nothing is connected, whoever began it. */
  readonly trip: GithubTrip | null;
  /** The trip was begun here, for this bot. */
  readonly own: boolean;
  /** Something of GitHub's is under way, and nothing else may start. */
  readonly busy: boolean;
  /**
   * Connects an account, and tells `connected` when there is one, also once the
   * bot's window is gone. Null while GitHub can't be connected here.
   */
  readonly add: ((connected: () => void) => void) | null;
  /** Does what an account's button says. Null while it can't be done here. */
  readonly act: ((linkId: string, action: GithubAccountAction) => void) | null;
  /**
   * Takes an account that couldn't be connected further. That is the last press
   * made again, so the tile's waits for the account as before.
   */
  readonly goOn: (
    connect: GithubDirectConnect,
    action: GithubAccountAction,
    connected: () => void,
  ) => void;
  /** Opens an account's page on GitHub. */
  readonly open: (linkId: string, url: string) => void;
  /** Gives up a request to an owner. Null while it can't be done here. */
  readonly giveUp: ((linkId: string) => void) | null;
  readonly failure: GithubPressFailure | null;
  /** Ends the trip, or clears what it says. */
  readonly leave: () => void;
}

/**
 * A listener of one press alone, by which what the press began is known. Made
 * outside the hook, where the compiler can't share one between presses.
 */
function askerOf(connected: (() => void) | null): GithubListAsker {
  return Object.assign(() => connected?.(), { oneTry: true } as const);
}

/** The trip under way, and who waits for its account. */
function tripOf(
  connection: GithubConnection,
  failure: GithubPressFailure | null,
): {
  readonly trip: GithubTrip;
  readonly askers: readonly GithubListAsker[];
} | null {
  const { attempt, connects, listOpen, message, row } = connection;
  const accounts = row?.github.accounts ?? [];
  if (attempt !== null && !attemptInstalledAccount(attempt, accounts))
    return {
      trip: { kind: "attempt", view: attempt },
      askers: attempt.askers,
    };
  const connect =
    connects.find(({ code }) => code === null) ??
    (listOpen ? undefined : connects.at(-1));
  if (connect !== undefined)
    return { trip: { kind: "connect", connect }, askers: connect.askers };
  if (listOpen)
    return { trip: { kind: "choosing" }, askers: connection.listAskers };
  return message === null || failure !== null
    ? null
    : {
        trip: { kind: "refused", line: message },
        askers: connection.messageAskers,
      };
}

/** Stands beside the button or the ✕ that was pressed, and not as a trip. */
function failureOf(
  { message, messageAskers }: GithubConnection,
  press: GithubPress | null,
): GithubPressFailure | null {
  if (press === null || press.kind === "add" || message === null) return null;
  const its =
    press.kind === "give-up"
      ? messageAskers.length === 0
      : messageAskers.includes(press.asker);
  return its
    ? { press: press.kind, linkId: press.linkId, reason: message }
    : null;
}

/**
 * Connects the environment's GitHub for a bot, in the bot's own row. Only the
 * tile's press is told of the account: bringing one back never brings back a
 * bot that was removed.
 */
export function useGithubTrip(
  {
    services,
    canConnect,
  }: {
    readonly services: ConnectorServicesResult;
    readonly canConnect: boolean;
  },
  botId: string,
  reread: () => Promise<void>,
): GithubTrips {
  const [last, setLast] = useState<{
    readonly botId: string;
    readonly press: GithubPress;
  } | null>(null);
  const press = last?.botId === botId ? last.press : null;
  const connection = useGithubConnect(
    services,
    canConnect,
    botId,
    () => undefined,
  );
  const { row } = connection;
  const openPage = useGithubAccountPage(connection, async () => {
    await Promise.all([connection.reread(), reread()]);
  });
  const failure = failureOf(connection, press);
  const running = tripOf(connection, failure);
  const trip = running?.trip ?? null;
  const here = canConnect && connection.scope !== null;
  /** What a press begins is told apart by its asker, for as long as it goes on. */
  const starts = (
    next: Exclude<GithubPress, { readonly kind: "give-up" }>,
  ): GithubStarts => {
    setLast({ botId, press: next });
    return connection.startsFor(next.asker);
  };
  const own =
    press !== null &&
    press.kind !== "give-up" &&
    running?.askers.includes(press.asker) === true;
  const accountOf = (linkId: string): GithubConnectorAccount | undefined =>
    row?.github.accounts.find((item) => item.linkId === linkId);
  const leave = (): void => {
    switch (trip?.kind) {
      case "attempt":
        // It stays on the row until it has ended: a Cancel can fail.
        if (trip.view.state.kind === "failed") dismissFailedReturn(trip.view);
        else void returnActions(trip.view).cancelAndWait();
        return;
      case "connect":
        connection.dismissConnect(trip.connect.installationId);
        return;
      case "choosing":
        connection.closeList();
        return;
      case "refused":
        connection.say(null);
        return;
      case undefined:
    }
  };
  return {
    connection,
    trip,
    own,
    busy: connection.busy || connection.listOpen,
    add: here
      ? (connected) =>
          starts({ kind: "add", asker: askerOf(connected) }).connect()
      : null,
    act: here
      ? (linkId, action) => {
          const account = accountOf(linkId);
          if (account === undefined) return;
          pressGithubAccountAction(
            {
              ...connection,
              ...starts({ kind: "account", linkId, asker: askerOf(null) }),
            },
            account,
            action,
            openPage,
          );
        }
      : null,
    goOn: (connect, action, connected) =>
      (own
        ? starts({
            ...press,
            asker: askerOf(press.kind === "add" ? connected : null),
          })
        : connection
      ).goOn(connect, action),
    open: (linkId, url) =>
      openPage(accountOf(linkId) ?? { linkId, accountLogin: null }, url),
    giveUp: here
      ? (linkId) => {
          const account = accountOf(linkId);
          if (account === undefined) return;
          setLast({ botId, press: { kind: "give-up", linkId } });
          void connection.disconnect(account).then(reread);
        }
      : null,
    failure,
    leave,
  };
}
