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
  | "skills"
  | "rate-limits"
  | "live-values"
  | "model-tiers";

const NEED_OPENING: Readonly<Record<TeamHostNeed, string>> = {
  guide: "The guide needs",
  skills: "Skills need",
  "rate-limits": "Rate limits need",
  "live-values": "Live values need",
  "model-tiers": "Model tiers need",
};

/**
 * A card that only a host running the picked configuration can fill, with no
 * such host picked. Five states:
 *
 * - the host inventory has not answered yet: no line at all, since an unread
 *   inventory is not an empty one;
 * - the host inventory could not be read: that, and Retry. An unread
 *   inventory is not an empty one, so this state claims nothing about where
 *   the configuration runs;
 * - the configuration runs somewhere, but nothing there can be reached right
 *   now: that, and Retry, which reads the host list again;
 * - a host OTHER than the one being viewed can be picked: `Pick one.`, which
 *   opens the picker;
 * - the only host that can be picked is the one already being viewed: the
 *   opening alone. Picking is no remedy when there is nothing to switch to;
 * - nothing runs it at all: a sandbox of the configuration's.
 *
 * Personal on Traycer cloud, with nothing listed that can be reached and no
 * sandbox listed, gets "Start a sandbox" and "Connect a computer" in place of
 * the third and last lines ("can be reached", "a sandbox of the
 * configuration's"). A listed sandbox comes back by its own Resume, so its
 * line stays.
 *
 * `Pick one.` is offered on `canSwitchViewingHost` — the same answer the
 * switch itself is drawn on — so the verb is never drawn where the picker
 * would open with nothing in it. A page that offers no host choice passes no
 * `onPickHost`, and its line never offers one.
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
        // The switch's own answer, not a copy of its rule: `Pick one.` is
        // drawn exactly where a switch would have somewhere to go.
        pickHost: canSwitchViewingHost(scope) ? props.onPickHost : null,
        onRetry: () => void scope.hosts.refetch(),
      })}
    </p>
  );
}

/** The line the card reads, by what the host inventory says. */
function needsHostLine(state: {
  readonly content: TeamHostNeed;
  readonly teamName: string;
  readonly personal: boolean;
  readonly unread: boolean;
  readonly listed: number;
  /** Whether any listed host can be reached at all. */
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
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={state.pickHost}
        >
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
