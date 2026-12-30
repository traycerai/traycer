import { useLayoutEffect, useRef, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import { attemptPhase } from "@/components/settings/environment/connector-attempt-status";
import {
  dismissFailedReturn,
  returnActions,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { useCodeEntry as useAttemptCodeEntry } from "@/components/settings/environment/use-code-entry";
import { useChatServicePress } from "@/hooks/bot-connectors/use-bot-chat-services";
import type { BotSlackApp } from "@/hooks/bot-connectors/use-bot-slack-app";
import {
  useSlackPage,
  type SlackPage,
} from "@/hooks/bot-connectors/use-slack-page";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useAppReturn } from "@/hooks/use-app-return";
import { useOpenLink } from "@/lib/links/open-link";
import {
  needsConnection,
  slackPressLeadsOn,
  ranOut,
  slackRowState,
  type SlackRowPress,
  type SlackRowState,
} from "./slack-row-model";

const MANAGE_APPS_URL = "https://slack.com/apps/manage";

export interface SlackRow {
  /** Null while Slack is only offered, as a tile or a card's own button. */
  readonly state: SlackRowState | null;
  readonly service: ChatService | null;
  /** "@Reviewer", as Slack shows or will show it. */
  readonly handle: string;
  /** How the bot stands with Slack is still being read. */
  readonly reading: boolean;
  /** A press is on its way, so no other may start. */
  readonly busy: boolean;
  readonly press: (press: Exclude<SlackRowPress, "copy_request">) => void;
  /** Whether a press on Slack adds the bot, or tells whom to ask for that. */
  readonly canAdd: boolean;
  readonly statusUnread: boolean;
  readonly statusFetching: boolean;
  readonly retryStatus: () => void;
  /** ✕: ends a wait, or clears a line. */
  readonly leave: () => void;
  /** Ends any open trip and any server wait or refusal, telling whether both are gone. */
  readonly leaveAll: () => Promise<boolean>;
  /** False while Slack makes the app and has not named it yet. */
  readonly canLeave: boolean;
  readonly turnedDown: () => void;
  readonly remove: () => Promise<void>;
}

/** The page of Slack's that a press opens, as the last read gave it. */
function pageOf(
  pressed: SlackRowPress,
  app: SlackAppState | undefined,
): { url: string; kind: "auth" | "service" } | null {
  switch (pressed) {
    case "manage_apps":
      return { url: MANAGE_APPS_URL, kind: "auth" };
    case "install":
      return app?.state === "install" ? { url: app.url, kind: "auth" } : null;
    case "open":
      return app?.state === "connected"
        ? { url: app.openUrl, kind: "service" }
        : null;
    default:
      return null;
  }
}

function slackIn(
  services: readonly ChatService[] | null | undefined,
): ChatService | null {
  return services?.find(({ provider }) => provider === "slack") ?? null;
}

/** Whether ✕ has something to end on the server, which goes on with an Add that failed. */
function knownToServer(
  service: ChatService | null,
  { refusal, failed }: Pick<BotSlackApp, "refusal" | "failed">,
): boolean {
  return (
    service !== null &&
    (service.waiting !== null ||
      service.removed ||
      service.organisationWide ||
      refusal === "admin_denied" ||
      failed === "connect")
  );
}

function canLeaveRow(
  slackApp: BotSlackApp,
  app: SlackAppState | undefined,
): boolean {
  return (
    slackApp.holder !== "connect" || (app !== undefined && "installKey" in app)
  );
}

/**
 * Whether the person is on Slack's page, from `leave` until they are back in
 * the app and the server has said again how the bot stands. A trip that worked
 * has mostly answered by then.
 */
function useAway({ refetch }: Pick<UseQueryResult, "refetch">): {
  readonly away: boolean;
  readonly leave: () => void;
} {
  const [away, setAway] = useState(false);
  useAppReturn(away, () => {
    void refetch({ cancelRefetch: false }).then(() => setAway(false));
  });
  return { away, leave: () => setAway(true) };
}

/** The environment's trip to Slack's page, where it is this bot's. */
function tripOfBot(
  page: SlackPage,
  service: ChatService | null,
  trip: "add" | "finish" | null,
  noPage: "add" | "finish" | null,
): {
  readonly attempt: ReturnView | null;
  /** A Finish in Slack that failed. An admin may still hold the request. */
  readonly finishFailed: boolean;
} {
  const waits = service?.waiting?.for === "workspace";
  const attempt = trip !== null || (page.own && waits) ? page.attempt : null;
  const failed =
    attempt === null
      ? noPage === "finish"
      : trip !== "add" &&
        attemptPhase(attempt) === "failed" &&
        !ranOut(attempt);
  return { attempt, finishFailed: waits && failed };
}

function canRemoveSlack(
  canEdit: boolean,
  services: BotSlackApp["status"],
  service: ChatService | null,
): boolean {
  return (
    canEdit &&
    services.isSuccess &&
    !services.isFetching &&
    !serviceUnread(services.data, "slack") &&
    service?.canEdit !== false
  );
}

/** One bot in Slack, wherever its row is drawn: Edit bot, or a bubble in chat. */
export function useSlackRow(args: {
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  /** The bot's own computer, whose environment Slack is connected in. */
  readonly hostId: string;
  readonly slackApp: BotSlackApp;
  readonly canEdit: boolean;
  /** Shows the bot's name, to change it. */
  readonly onRename: () => void;
  /** Connect found that this bot answers with its handle here. */
  readonly onHandle: () => void;
}): SlackRow {
  const { bot, slackApp, canEdit } = args;
  const services = slackApp.status;
  const chat = useChatServicePress(bot);
  const page = useSlackPage(args.hostId, bot.botChatId);
  const openLink = useOpenLink();
  const [asked, setAsked] = useState(false);
  /** The press that this row's open trip began with. */
  const [trip, setTrip] = useState<"add" | "finish" | null>(null);
  /** The press for which Slack's page could not be opened. */
  const [noPage, setNoPage] = useState<"add" | "finish" | null>(null);
  const [ending, setEnding] = useState(false);
  /** The row's presses can share one trip. How it ends is the last one's to settle. */
  const lastTrip = useRef(0);
  /** Whether the ✕ pressed on the open trip ends the server's wait as well. */
  const leaving = useRef<boolean | null>(null);
  const { away, leave: goAway } = useAway(services);
  const statusUnread =
    services.isError || serviceUnread(services.data, "slack");
  const service = statusUnread ? null : slackIn(services.data?.services);
  const { attempt, finishFailed } = tripOfBot(page, service, trip, noPage);
  const { app } = slackApp;
  const asks = asked && needsConnection(service) !== null;
  const reading =
    app !== undefined && app.state !== "connected" && services.isLoading;
  const facts = {
    app,
    open: page.attempt,
    refusal: slackApp.refusal,
    failed: slackApp.failed,
    statusUnread,
    canRemove: canRemoveSlack(canEdit, services, service),
    service,
  };
  const latest = useRef(facts);
  useLayoutEffect(() => {
    latest.current = facts;
  });

  /** Ends the wait on the server too, where it holds one. */
  const clearAfterAttempt = async (hadTrip: boolean): Promise<boolean> => {
    setNoPage(null);
    chat.reset();
    if (latest.current.statusUnread) return false;
    const { app: currentApp, service: latestService } = latest.current;
    if (latestService?.canEdit === false) {
      slackApp.dismiss();
      return true;
    }
    if (
      currentApp !== undefined &&
      "installKey" in currentApp &&
      currentApp.state !== "connected"
    ) {
      slackApp.dismiss();
      return slackApp.disconnect(currentApp.installKey);
    }
    const read = hadTrip ? await services.refetch() : null;
    if (read?.isError || serviceUnread(read?.data, "slack")) return false;
    const currentService = read ? slackIn(read.data?.services) : latestService;
    if (knownToServer(currentService, latest.current)) {
      const ok = await chat
        .mutateAsync({ provider: "slack", action: "dismiss" })
        .then(
          () => true,
          () => false,
        );
      if (!ok) return false;
    }
    slackApp.dismiss();
    return true;
  };

  /**
   * Reads how the bot stands once a trip is cancelled. A server can go on
   * saying that the bot waits, though nobody was asked: `endsWait` ends that.
   */
  const settle = async (endsWait: boolean): Promise<void> => {
    setAsked(false);
    setNoPage(null);
    setEnding(true);
    chat.reset();
    const [read] = await Promise.all([
      services.refetch(),
      slackApp.query.refetch(),
    ]);
    if (
      endsWait &&
      !read.isError &&
      !serviceUnread(read.data, "slack") &&
      slackIn(read.data?.services)?.waiting?.for === "workspace"
    )
      await chat
        .mutateAsync({ provider: "slack", action: "dismiss" })
        .catch(() => null);
    setEnding(false);
  };
  const takeLeaving = (): boolean | null => {
    const endsWait = leaving.current;
    leaving.current = null;
    return endsWait;
  };
  /** ✕ on a trip, which stays on the row until it has ended: a Cancel can fail. */
  const leaveTrip = async (): Promise<void> => {
    // An admin may hold the request that Finish in Slack goes back to. Its ✕
    // ends the wait only where the row already says that the bot waits. After a
    // Cancel that failed, Cancel again does what that one was to do.
    if (leaving.current === null) leaving.current = trip !== "finish" || !away;
    setEnding(true);
    if (attempt !== null && !(await page.cancel(attempt))) {
      setEnding(false);
      return;
    }
    setTrip(null);
    // Null where the trip has told this row that it ended.
    const endsWait = takeLeaving();
    if (endsWait !== null) await settle(endsWait);
  };

  const openPage = (
    press: "add" | "finish",
    onlyPerson: boolean,
    onSignedIn: () => void,
    onEnded: () => void,
  ): void => {
    leaving.current = null;
    lastTrip.current += 1;
    const opened = lastTrip.current;
    setTrip(press);
    const { open } = latest.current;
    if (open === null || attemptPhase(open) === "failed") goAway();
    page.open({
      onlyPerson,
      onEnd: (end, cancelledHere) => {
        if (end === "connected") {
          setAsked(false);
          setTrip(null);
          setNoPage(null);
          onSignedIn();
          return;
        }
        onEnded();
        if (end === "failed") {
          setTrip(null);
          setNoPage(press);
          return;
        }
        if (end === "attempt_failed") return;
        setTrip(null);
        if (end !== "cancelled" || opened !== lastTrip.current) return;
        // Another row's Cancel ends the trip they share, and an admin may hold
        // this bot's request by then. Cancel on Slack's page asks nobody.
        void settle(takeLeaving() ?? (press === "add" && !cancelledHere));
      },
    });
    // The press only joined the trip that was open.
    if (open === null || attemptPhase(open) !== "waiting") return;
    goAway();
    const { openAgain, restart } = returnActions(open);
    if (open.copyLimit) restart();
    else openAgain();
  };
  /** Clears the line that the last press left, before the next one. */
  const startOver = (): void => {
    slackApp.endTrip();
    if (attempt !== null) dismissFailedReturn(attempt);
    chat.reset();
    setNoPage(null);
    setTrip(null);
  };
  const add = (): void => {
    startOver();
    if (needsConnection(service) !== null) setAsked(true);
    else
      slackApp.connect({
        signIn: (onSignedIn, onEnded) =>
          openPage("add", service !== null, onSignedIn, onEnded),
        onHandle: args.onHandle,
      });
  };
  const finish = (): void => {
    startOver();
    slackApp.finish({
      signIn: (onSignedIn, onEnded) =>
        openPage("finish", false, onSignedIn, onEnded),
      onHandle: args.onHandle,
    });
  };
  const press: SlackRow["press"] = (pressed) => {
    if (
      latest.current.statusUnread &&
      pressed !== "open" &&
      pressed !== "rename"
    )
      return;
    const page = pageOf(pressed, app);
    if (page !== null) {
      void openLink(page.url, page.kind, null);
      return;
    }
    switch (pressed) {
      case "add":
        if (finishFailed && attempt !== null) finish();
        else add();
        return;
      case "finish":
      case "connect_again":
        finish();
        return;
      case "permissions":
        chat.mutate(
          { provider: "slack", action: "permissions" },
          {
            onSuccess: (asked) => {
              if (asked !== null) void openLink(asked, "auth", null);
            },
          },
        );
        return;
      case "rename":
        args.onRename();
        return;
      case "read_again":
        void slackApp.query.refetch();
        return;
      case "manage_apps":
      case "install":
      case "open":
        return;
    }
  };

  return {
    state: slackApp.own
      ? slackRowState({
          botName: args.botName,
          canEdit,
          app: reading ? undefined : app,
          readFailed: slackApp.query.isError,
          service,
          refusal: slackApp.refusal,
          failed: slackApp.failed,
          holder: ending ? "sign_in" : slackApp.holder,
          attempt,
          away,
          asked: asks,
          noPage,
          pressFailed: chat.isError,
        })
      : null,
    service,
    handle: `@${app?.state === "connected" ? app.name : args.botName}`,
    reading,
    busy: ending || chat.isPending || slackApp.holder === "disconnect",
    press,
    canAdd: !statusUnread && slackPressLeadsOn(canEdit, service),
    statusUnread,
    statusFetching: services.isFetching,
    retryStatus: () => void services.refetch(),
    leave: () => {
      if (!canEdit) {
        setAsked(false);
        return;
      }
      if (finishFailed) {
        startOver();
        return;
      }
      slackApp.endTrip();
      if (attempt !== null && attemptPhase(attempt) === "failed")
        dismissFailedReturn(attempt);
      else if (attempt !== null || slackApp.holder === "sign_in") {
        void leaveTrip();
        return;
      }
      setTrip(null);
      // Goes back to what the row said before Slack was pressed.
      if (asks) {
        setAsked(false);
        setNoPage(null);
        return;
      }
      void clearAfterAttempt(false);
    },
    leaveAll: async () => {
      if (latest.current.statusUnread) return false;
      if (!canEdit) {
        setAsked(false);
        return true;
      }
      if (finishFailed) {
        startOver();
        return false;
      }
      slackApp.endTrip();
      const hadOpenAttempt =
        attempt !== null && attemptPhase(attempt) !== "failed";
      if (hadOpenAttempt) {
        if (!(await page.cancel(attempt))) return false;
      } else if (attempt !== null) {
        dismissFailedReturn(attempt);
      }
      setTrip(null);
      setAsked(false);
      if (latest.current.app?.state === "connected") return false;
      return clearAfterAttempt(hadOpenAttempt || slackApp.holder === "sign_in");
    },
    canLeave: canLeaveRow(slackApp, app),
    turnedDown: () => {
      if (!latest.current.statusUnread)
        chat.mutate({ provider: "slack", action: "turned_down" });
    },
    remove: async () => {
      if (
        latest.current.canRemove &&
        app?.state === "connected" &&
        latest.current.app?.state === "connected" &&
        app.installKey === latest.current.app.installKey
      )
        await slackApp.disconnect(app.installKey);
    },
  };
}

/** Only a field the person asked for replaces the row's buttons. */
export interface CodeEntry {
  readonly view: ReturnView | null;
  readonly asked: boolean;
  readonly open: (() => void) | null;
  readonly close: (() => void) | null;
}

export function useCodeEntry(attempt: ReturnView | null): CodeEntry {
  const { entering, asked, enterCode, back } = useAttemptCodeEntry(attempt);
  return {
    view: entering ? attempt : null,
    asked,
    open: enterCode,
    close: back,
  };
}
