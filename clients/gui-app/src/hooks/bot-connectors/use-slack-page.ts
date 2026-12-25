import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import {
  connectorKey,
  returnActions,
  returnView,
  subscribeReturns,
  type ReturnEnd,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { connectFromSettings } from "@/components/settings/environment/unified-connector-connect";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import {
  useConnectorServices,
  useRenderedConnectorServicesRead,
} from "@/hooks/environment/use-connector-services";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

const CATALOGUE_ID = "slack";

/** `attempt_failed` leaves an attempt that says why; `failed` never got that far. */
type SlackPageEnd = ReturnEnd | "failed" | "attempt_failed";

/** The bots whose press opened or joined an environment's trip. */
const useTripBots = create<Readonly<Record<string, readonly string[]>>>(
  () => ({}),
);

function changeTripBots(
  environmentId: string,
  change: (bots: readonly string[]) => readonly string[],
): void {
  useTripBots.setState((trips) => ({
    [environmentId]: change(trips[environmentId] ?? []),
  }));
}

export interface SlackPageTrip {
  /**
   * Where Slack is connected already, its page is asked only who the person
   * is. Otherwise the person connects it, in place of whoever did before.
   */
  readonly onlyPerson: boolean;
  /**
   * Told also once the row is gone. `cancelledHere`: the Cancel was pressed in
   * the app, for any bot of the trip, and not on Slack's page.
   */
  readonly onEnd: (end: SlackPageEnd, cancelledHere: boolean) => void;
}

export interface SlackPage {
  /** The trip to Slack's page that is open in the bot's environment. */
  readonly attempt: ReturnView | null;
  /** Whether this bot's press opened or joined it. */
  readonly own: boolean;
  readonly open: (trip: SlackPageTrip) => void;
  readonly cancel: (attempt: ReturnView) => Promise<boolean>;
}

/** Slack's own page, opened from a bot's row and followed there. */
export function useSlackPage(hostId: string, botChatId: string): SlackPage {
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, "at-once");
  const services = useConnectorServices(environmentId);
  const read = useRenderedConnectorServicesRead(services.answer);
  const row = services.data?.connectors.find(
    (service) => service.catalogueId === CATALOGUE_ID,
  );
  const attempt = useConnectorReturn(environmentId, CATALOGUE_ID, null);
  const own = useTripBots(
    (trips) =>
      environmentId !== null &&
      (trips[environmentId] ?? []).includes(botChatId),
  );
  const shown = useRef<string | null>(null);
  const latest = useRef({ read, row });
  useLayoutEffect(() => {
    latest.current = { read, row };
  });
  useLayoutEffect(() => {
    shown.current = environmentId;
    return () => {
      shown.current = null;
    };
  }, [environmentId]);

  const open = ({ onlyPerson, onEnd }: SlackPageTrip): void => {
    const { read: pressed, row: slack } = latest.current;
    const environment = shown.current;
    if (environment === null || pressed === null || slack === undefined) {
      onEnd("failed", false);
      return;
    }
    const key = connectorKey(environment, CATALOGUE_ID, null);
    const before = returnView(key);
    const joins = before !== null && before.state.kind !== "failed";
    changeTripBots(environment, (bots) => [...(joins ? bots : []), botChatId]);
    const person = onlyPerson && slack.events?.status === "connected";
    const lifetime = (): boolean =>
      (shown.current ?? environment) === environment &&
      pressed.cloud.onOriginSignIn() &&
      pressed.auth.currentAuthEra().identity === pressed.viewerId;
    let stop = (): void => undefined;
    let told = false;
    let over = false;
    const tell = (end: SlackPageEnd, cancelledHere: boolean): void => {
      if (over) return;
      told = true;
      // A retry keeps these callbacks, and may connect after a refusal.
      over = end !== "attempt_failed";
      stop();
      if (end !== "attempt_failed")
        changeTripBots(environment, (bots) =>
          bots.filter((bot) => bot !== botChatId),
        );
      onEnd(end, cancelledHere);
    };
    if (joins)
      stop = subscribeReturns(() => {
        if (!lifetime()) stop();
        else if (returnView(key)?.state.kind === "failed")
          tell("attempt_failed", false);
      });
    void connectFromSettings({
      environmentId: environment,
      cloud: pressed.cloud,
      read: pressed,
      name: "Slack",
      target: {
        kind: "service",
        row: slack,
        reconnect: !person,
        person,
      },
      current: () => pressed.accessCurrent() && lifetime(),
      lifetime,
      refused: (_code, _serverId, attempt) =>
        tell(attempt === null ? "failed" : "attempt_failed", false),
      ended: tell,
      needsBots: true,
    }).finally(() => {
      if (!told && returnView(key) === null) tell("failed", false);
    });
  };
  return {
    attempt,
    own,
    open,
    cancel: (view) => returnActions(view).cancelAndWait(),
  };
}
