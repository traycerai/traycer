import { useCallback, useLayoutEffect, useRef, useState } from "react";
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
import {
  useBotChatServicesQuery,
  useChatServicePress,
} from "@/hooks/bot-connectors/use-bot-chat-services";
import type { BotSlackApp } from "@/hooks/bot-connectors/use-bot-slack-app";
import {
  useSlackPage,
  type SlackPageTrip,
} from "@/hooks/bot-connectors/use-slack-page";
import { useRereadOnReturn } from "@/hooks/environment/use-reread-after-add-to-team";
import { useOpenLink } from "@/lib/links/open-link";
import {
  needsConnection,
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
  /** A press is on its way, so no other may start. */
  readonly busy: boolean;
  readonly press: (press: Exclude<SlackRowPress, "copy_request">) => void;
  /** ✕: ends a wait, or clears a line. */
  readonly leave: () => void;
  /** Ends any open trip and any server wait or refusal, telling whether both are gone. */
  readonly leaveAll: () => Promise<boolean>;
  /** False while Slack makes the app and has not named it yet. */
  readonly canLeave: boolean;
  readonly turnedDown: () => void;
  readonly remove: () => Promise<void>;
}

/** The page of Slack's that a press opens, as the last reads gave it. */
function pageOf(
  pressed: SlackRowPress,
  app: SlackAppState | undefined,
  service: ChatService | null,
): string | null {
  switch (pressed) {
    case "manage_apps":
      return MANAGE_APPS_URL;
    case "install":
      return app?.state === "install" ? app.url : null;
    case "open":
      return app?.state === "connected" ? app.openUrl : null;
    case "finish":
      return service?.waiting?.finishUrl ?? null;
    default:
      return null;
  }
}

function slackIn(
  services: readonly ChatService[] | null | undefined,
): ChatService | null {
  return services?.find(({ provider }) => provider === "slack") ?? null;
}

function knownToServer(
  service: ChatService | null,
  refusal: BotSlackApp["refusal"],
): boolean {
  return (
    service !== null &&
    (service.waiting !== null ||
      service.removed ||
      service.organisationWide ||
      refusal === "admin_denied")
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
  const back = useCallback(
    () => refetch({ cancelRefetch: false }).then(() => setAway(false)),
    [refetch],
  );
  useRereadOnReturn(away, back);
  return { away, leave: () => setAway(true) };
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
  const services = useBotChatServicesQuery(bot, slackApp.own);
  const chat = useChatServicePress(bot);
  const page = useSlackPage(args.hostId);
  const openLink = useOpenLink();
  const [asked, setAsked] = useState(false);
  /** The press that this row's open trip began with. */
  const [trip, setTrip] = useState<"add" | "finish" | null>(null);
  const [noPage, setNoPage] = useState(false);
  const [ending, setEnding] = useState(false);
  const adding = useRef(0);
  /** The row's presses can share one trip. How it ends is the last one's to settle. */
  const lastTrip = useRef(0);
  /** Whether the ✕ pressed on the open trip ends the server's wait as well. */
  const leaving = useRef<boolean | null>(null);
  const { away, leave: goAway } = useAway(services);
  const service = slackIn(services.data);
  const attempt =
    trip !== null || service?.waiting?.for === "workspace"
      ? page.attempt
      : null;
  const { app } = slackApp;
  const asks = asked && needsConnection(service) !== null;
  const reading =
    app !== undefined && app.state !== "connected" && services.isLoading;
  const facts = {
    app,
    open: page.attempt,
    refusal: slackApp.refusal,
    service,
  };
  const latest = useRef(facts);
  useLayoutEffect(() => {
    latest.current = facts;
  });

  /** Ends the wait on the server too, where it holds one. */
  const clearAfterAttempt = async (hadTrip: boolean): Promise<boolean> => {
    setNoPage(false);
    chat.reset();
    const { app: currentApp, refusal, service: latestService } = latest.current;
    if (
      currentApp !== undefined &&
      "installKey" in currentApp &&
      currentApp.state !== "connected"
    ) {
      slackApp.dismiss();
      return slackApp.disconnect(currentApp.installKey);
    }
    const currentService = hadTrip
      ? slackIn((await services.refetch()).data)
      : latestService;
    if (knownToServer(currentService, refusal)) {
      const ok = await chat
        .mutateAsync({ provider: "slack", action: "dismiss" })
        .then(
          () => true,
          () => false,
        );
      if (ok) slackApp.dismiss();
      return ok;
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
    setNoPage(false);
    setEnding(true);
    chat.reset();
    const [{ data }] = await Promise.all([
      services.refetch(),
      slackApp.query.refetch(),
    ]);
    if (endsWait && slackIn(data)?.waiting?.for === "workspace")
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
    trip: Pick<SlackPageTrip, "onlyPerson" | "waitingBot">,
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
      ...trip,
      onEnd: (end) => {
        if (end === "connected") {
          setAsked(false);
          setTrip(null);
          setNoPage(false);
          onSignedIn();
          return;
        }
        onEnded();
        if (end === "failed") {
          setTrip(null);
          setNoPage(true);
          return;
        }
        if (end === "attempt_failed") return;
        setTrip(null);
        if (end !== "cancelled" || opened !== lastTrip.current) return;
        // Another row's Cancel ends the trip they share, and an admin may hold
        // this bot's request by then. Cancel on Slack's page asks nobody.
        const elsewhere = latest.current.open?.cancelling === true;
        void settle(takeLeaving() ?? (press === "add" && !elsewhere));
      },
    });
    // The press only joined the trip that this row already had open.
    if (attempt === null || attemptPhase(attempt) !== "waiting") return;
    goAway();
    const { openAgain, restart } = returnActions(attempt);
    if (attempt.copyLimit) restart();
    else openAgain();
  };
  /** Slack's page for an Add, whose wait the server has just begun. */
  const openPageForAdd = async (
    onSignedIn: () => void,
    onEnded: () => void,
  ): Promise<void> => {
    const press = adding.current;
    const { data } = await services.refetch();
    // ✕ ended it before the page was open.
    if (press !== adding.current) return;
    openPage(
      "add",
      {
        onlyPerson: service !== null,
        waitingBot:
          slackIn(data)?.waiting?.for === "workspace" ? bot.botChatId : null,
      },
      onSignedIn,
      onEnded,
    );
  };
  /** Clears the line that the last press left, before the next one. */
  const startOver = (): void => {
    slackApp.endTrip();
    if (attempt !== null) dismissFailedReturn(attempt);
    chat.reset();
    setNoPage(false);
    setTrip(null);
  };
  const add = (): void => {
    startOver();
    if (needsConnection(service) !== null) setAsked(true);
    else
      slackApp.connect({
        signIn: (onSignedIn, onEnded) =>
          void openPageForAdd(onSignedIn, onEnded),
        onHandle: args.onHandle,
      });
  };
  const press: SlackRow["press"] = (pressed) => {
    const url = pageOf(pressed, app, service);
    if (url !== null) {
      void openLink(url, "auth", null);
      return;
    }
    switch (pressed) {
      case "add":
        add();
        return;
      case "finish":
      case "connect_again":
        startOver();
        slackApp.finish({
          signIn: (onSignedIn, onEnded) =>
            openPage(
              "finish",
              { onlyPerson: false, waitingBot: null },
              onSignedIn,
              onEnded,
            ),
          onHandle: args.onHandle,
        });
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
    busy: ending || chat.isPending || slackApp.holder === "disconnect",
    press,
    leave: () => {
      adding.current += 1;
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
        setNoPage(false);
        return;
      }
      void clearAfterAttempt(false);
    },
    leaveAll: async () => {
      adding.current += 1;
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
    turnedDown: () => chat.mutate({ provider: "slack", action: "turned_down" }),
    remove: async () => {
      if (app?.state === "connected") await slackApp.disconnect(app.installKey);
    },
  };
}

/** Which attempt's return code is being typed. The next one starts without. */
export function useCodeEntry(attempt: ReturnView | null): {
  readonly view: ReturnView | null;
  readonly open: () => void;
  readonly close: () => void;
} {
  const [typing, setTyping] = useState<number | null>(null);
  const entering =
    attempt !== null &&
    typing === attempt.phase &&
    attemptPhase(attempt) === "waiting";
  return {
    view: entering ? attempt : null,
    open: () => setTyping(attempt?.phase ?? null),
    close: () => setTyping(null),
  };
}
