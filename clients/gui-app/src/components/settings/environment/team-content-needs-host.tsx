import type { ReactNode } from "react";
import { withIndefiniteArticle } from "@traycer/protocol/host/notifications/indefinite-article";
import { Button } from "@/components/ui/button";
import { ComputerNeededActions } from "@/components/host/computer-needed-actions";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import {
  canSwitchViewingHost,
  useTeamViewingHost,
} from "@/hooks/environment/team/use-team-viewing-host";
import { useConfigurationIsPersonal } from "./configuration-source";

/** What a card needs a host for, as its line opens. */
export type TeamHostNeed =
  | "guide"
  | "rate-limits"
  | "live-values"
  | "model-tiers";

const NEED_OPENING: Readonly<Record<TeamHostNeed, string>> = {
  guide: "The guide needs",
  "rate-limits": "Rate limits need",
  "live-values": "Live values need",
  "model-tiers": "Model tiers need",
};

/**
 * A card that only a host running the picked configuration can fill, with no
 * such host picked.
 *
 * For Personal on Traycer cloud, offer to connect a computer after a
 * successful read finds no selectable host and no sandbox. A host
 * binding also lets the card offer to start a sandbox. Keep the usual
 * status line for listed sandboxes that may need resuming.
 *
 * `Pick one.` is offered on `canSwitchViewingHost` — the same answer the
 * switch itself is drawn on — so the verb is never drawn where the picker
 * would open with nothing in it.
 */
export function TeamContentNeedsHost(props: {
  readonly content: TeamHostNeed;
  readonly teamName: string;
  readonly onPickHost: (() => void) | null;
}): ReactNode {
  const scope = useTeamViewingHost();
  const personal = useConfigurationIsPersonal();
  const servedByCloud = useServedByCloud();
  const hosts = environmentReadData(scope.hosts)?.hosts ?? [];
  // An inventory with no answer is not an empty one either, whether a read is
  // in flight or the read is disabled and never asked: until it answers, the
  // card has nothing true to say about where the configuration runs, so it
  // says nothing. `isPending` is that condition - no data - and not
  // `isLoading`, which is `isPending && isFetching` and so false for a
  // disabled read, where every line this card can draw would be a claim about
  // an inventory nobody read.
  if (scope.hosts.isPending) return null;
  const reachable = hosts.some((host) => scope.canSelectHost(host.hostId));
  if (
    personal &&
    servedByCloud &&
    !scope.hosts.isError &&
    !reachable &&
    !hosts.some((host) => host.kind === "sandbox")
  )
    return <ComputerNeededActions placement={null} />;
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-1 text-ui-sm text-muted-foreground"
    >
      {needsHostLine({
        content: props.content,
        teamName: props.teamName,
        personal,
        unread: scope.hosts.isError,
        listed: hosts.length,
        reachable,
        pickHost:
          props.onPickHost !== null && canSwitchViewingHost(scope)
            ? props.onPickHost
            : null,
        onRetry: () => void scope.hosts.refetch(),
      })}
    </p>
  );
}

function needsHostLine(state: {
  readonly content: TeamHostNeed;
  readonly teamName: string;
  readonly personal: boolean;
  readonly unread: boolean;
  readonly listed: number;
  readonly reachable: boolean;
  /** Opens the picker, when it would offer a host other than the one being viewed. */
  readonly pickHost: (() => void) | null;
  readonly onRetry: () => void;
}): ReactNode {
  const retry = (
    <Button type="button" variant="link" size="sm" onClick={state.onRetry}>
      Retry
    </Button>
  );
  if (state.unread) {
    return (
      <>
        <span>
          Couldn&apos;t read {state.teamName}&apos;s{" "}
          {state.personal ? "computers" : "hosts"}.
        </span>
        {retry}
      </>
    );
  }
  if (!state.reachable && state.listed > 0) {
    return (
      <>
        <span>
          No {state.personal ? "computer" : "host"} running {state.teamName} can
          be reached.
        </span>
        {retry}
      </>
    );
  }
  const opening = (
    <span>
      {NEED_OPENING[state.content]} a host running {state.teamName}.
    </span>
  );
  if (state.pickHost !== null) {
    return (
      <>
        {opening}
        <Button type="button" variant="link" size="sm" onClick={state.pickHost}>
          Pick one.
        </Button>
      </>
    );
  }
  // A reachable host with nothing to switch to: the one that can be picked is
  // the one already being viewed, so the opening is the whole line.
  if (state.reachable) return opening;
  return (
    <>
      {opening}
      <span>
        Start {withIndefiniteArticle(state.teamName)} sandbox to see{" "}
        {state.content === "guide" ? "it" : "them"}.
      </span>
    </>
  );
}
