import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { useOpenLink } from "@/lib/links/open-link";
import { useRunnerHost } from "@/providers/use-runner-host";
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
  const runnerHost = useRunnerHost();
  useEffect(() => {
    if (!away) return;
    const back = (): void => {
      void refetch({ cancelRefetch: false }).then(() => setAway(false));
    };
    window.addEventListener("focus", back);
    const resumed = runnerHost.onSystemResumed((event) => {
      if (!event.screenLocked) back();
    });
    return () => {
      window.removeEventListener("focus", back);
      resumed.dispose();
    };
  }, [away, refetch, runnerHost]);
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
  const [trip, setTrip] = useState(false);
  const [noPage, setNoPage] = useState(false);
  const adding = useRef(0);
  const { away, leave: goAway } = useAway(services);
  const service =
    services.data?.find(({ provider }) => provider === "slack") ?? null;
  const attempt =
    trip || service?.waiting?.for === "workspace" ? page.attempt : null;
  const { app } = slackApp;
  const asks = asked && needsConnection(service) !== null;
  const reading =
    app !== undefined && app.state !== "connected" && services.isLoading;
  const joins =
    page.attempt !== null && attemptPhase(page.attempt) !== "failed";
  const latest = useRef({ app, joins, refusal: slackApp.refusal, service });
  useLayoutEffect(() => {
    latest.current = { app, joins, refusal: slackApp.refusal, service };
  });

  /** Ends the wait on the server too, where it holds one. */
  const clearAfterAttempt = async (hadAttempt: boolean): Promise<boolean> => {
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
    let currentService = latestService;
    if (hadAttempt && currentService?.waiting?.for === "workspace") {
      const refreshed = await services.refetch();
      if (refreshed.data !== undefined)
        currentService =
          refreshed.data?.find(({ provider }) => provider === "slack") ?? null;
    }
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

  const openPage = (
    trip: Pick<SlackPageTrip, "onlyPerson" | "waitingBot">,
    onSignedIn: () => void,
    onEnded: () => void,
  ): void => {
    setTrip(true);
    if (!latest.current.joins) goAway();
    page.open({
      ...trip,
      onEnd: (end) => {
        if (end === "connected") {
          setAsked(false);
          setTrip(false);
          setNoPage(false);
          onSignedIn();
          return;
        }
        onEnded();
        if (end === "failed") {
          setTrip(false);
          setNoPage(true);
          return;
        }
        if (end === "attempt_failed") return;
        setTrip(false);
        if (end !== "cancelled") return;
        // Cancel on Slack's page ends the wait there: the reads tell.
        setAsked(false);
        setNoPage(false);
        chat.reset();
        void slackApp.query.refetch();
        void services.refetch();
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
    const slack = data?.find(({ provider }) => provider === "slack");
    openPage(
      {
        onlyPerson: service !== null,
        waitingBot: slack?.waiting?.for === "workspace" ? bot.botChatId : null,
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
    setTrip(false);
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
          holder: slackApp.holder,
          attempt,
          away,
          asked: asks,
          noPage,
          pressFailed: chat.isError,
        })
      : null,
    service,
    handle: `@${app?.state === "connected" ? app.name : args.botName}`,
    busy: chat.isPending || slackApp.holder === "disconnect",
    press,
    leave: () => {
      adding.current += 1;
      slackApp.endTrip();
      if (attempt !== null && attemptPhase(attempt) !== "failed") {
        // Stays on the row until it has ended: a Cancel can fail.
        returnActions(attempt).cancel();
        return;
      }
      if (attempt !== null) dismissFailedReturn(attempt);
      setTrip(false);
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
      setTrip(false);
      setAsked(false);
      if (latest.current.app?.state === "connected") return false;
      return clearAfterAttempt(hadOpenAttempt);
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
