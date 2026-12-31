import { useMovingHost } from "@/stores/settings/move-activity";
import { useCallback, useMemo } from "react";
import { useLandingDraftHostPin } from "@/hooks/host/use-composer-surface-host-pin";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useNewBotHostPin } from "@/hooks/host/use-new-bot-host-pin";
import type { SurfaceHostPin } from "@/hooks/host/use-surface-host-pin";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  composerHostLabel,
  namedComputerIsDead,
  type LandingPlacementTarget,
} from "@/lib/composer/landing-placement";

export interface ComposerPlacement {
  /** The window's composer pin. Write it from the picker; read below for use. */
  readonly pin: SurfaceHostPin;
  /**
   * READ scope: the client this composer's queries (catalog, mentions,
   * workspace resolution, usage) run on. Mutable while following, which is
   * correct for reads - they should re-point when derivation moves.
   */
  readonly target: LandingPlacementTarget;
  /**
   * SUBMIT scope: identical except its client is FROZEN to `resolvedHostId`
   * for the duration of a submit. Pass this - never `target` - to anything
   * that creates. See the frozen-requester note below.
   */
  readonly submitTarget: LandingPlacementTarget;
  /** Names an arbitrary host for notice copy, resolved late. */
  readonly hostLabelFor: (hostId: string | null) => string;
  /**
   * Whether a move of the EFFECTIVE host re-points this composer. True only
   * when the serving computer answered: no override, no pin in force, and no
   * other tier of `newBotHost`.
   */
  readonly followsEffective: boolean;
}

export interface LandingComposerPlacement extends ComposerPlacement {
  /** Nothing can take the bot: the one state that suggests "New sandbox". */
  readonly nothingCanTake: boolean;
  /** The draft was opened for one machine. */
  readonly named: boolean;
  /** `newBotHost` chose the host, and it does not serve the app. */
  readonly placedByRule: boolean;
}

/**
 * One resolution of "where would this composer place new work",
 * so the chip, the RPCs the composer makes, its creates, and its
 * submit-time refusal can never be derived independently and disagree.
 *
 * `overrideHostId` is a caller-supplied host that outranks the pin: the
 * new-conversation modal's row-scoped request names one, and the picker goes
 * inert for it. `null` means "this surface owns its placement": the
 * landing composer resolves its WINDOW-keyed pin ?? the rule of `newBotHost`
 * for a new task, given what is staged for `draftId` (this hook);
 * a task's New bot dialog resolves its draft's own host ?? the task's pin ??
 * the rule of `newBotHost` (`useEpicConversationPlacement` below).
 *
 * **Two clients, deliberately.**
 *
 * `target.client` addresses the tier that answered: a composer that is
 * unpinned - or pinned to a host that has died, which resolves the same way -
 * reads through the app-wide bound client and re-points when derivation moves;
 * one that anything else answered for reads that host.
 * That is right for queries and wrong for creates: the app-wide client rebinds IN
 * PLACE, so a multi-RPC submit chain (`epic.create` → `epic.createChat`) that awaits between steps can have later steps land
 * on host B against an epic created on host A. Nothing in the chain would
 * notice, because the client object never changed identity.
 *
 * `submitTarget.client` therefore resolves the RESOLVED host id, not the pin -
 * `useHostClientForHostId(resolvedHostId)` returns a pinned requester whose
 * `getActiveHostId()` is frozen to that id for life, so every RPC in a chain
 * provably targets the host the placement resolved, even while following. When
 * that host cannot be addressed at all the requester is `null`, which
 * `resolveLandingPlacement` refuses on - an honest refusal instead of a
 * silently re-pointed create.
 */
export function useComposerPlacement(
  overrideHostId: string | null,
  draftId: string | null,
): LandingComposerPlacement {
  const pin = useLandingDraftHostPin(draftId);
  const placement = useComposerPlacementForPin(
    pin,
    overrideHostId,
    pin.resolvedFrom === "effective",
  );
  return {
    ...placement,
    nothingCanTake: overrideHostId === null && pin.nothingCanTake,
    named: overrideHostId !== null,
    placedByRule:
      overrideHostId === null &&
      pin.resolvedFrom !== "pin" &&
      pin.resolvedFrom !== "effective",
  };
}

export interface EpicConversationPlacementInput {
  readonly epicId: string;
  /** A caller-NAMED host (the row-scoped request); the picker goes inert. */
  readonly overrideHostId: string | null;
}

export interface EpicConversationPlacement extends ComposerPlacement {
  /** Nothing can take the bot: the one state that suggests "New sandbox". */
  readonly nothingCanTake: boolean;
  /** This machine is shown while its owner is still being read: Send waits. */
  readonly ownerPending: boolean;
  /** This machine may take this task's bots, as far as is known. */
  readonly thisComputerAllowed: boolean;
}

/**
 * The placement of a task's New bot dialog:
 *
 *     override ?? the draft's own host ?? pin(task) ?? newBotHost(task)
 *
 * The draft's own host is what a person picked for it, or the rule's answer
 * held since the draft had something in it. `pin(task)` is a host chosen for
 * the task's next bot while no draft had taken it. Neither says where the
 * last bot went: the rule reads that from the task's chats. A dead host among
 * the first two stays: submit refuses until it recovers.
 */
export function useEpicConversationPlacement(
  input: EpicConversationPlacementInput,
): EpicConversationPlacement {
  const pin = useNewBotHostPin(input.epicId, input.overrideHostId);
  const placement = useComposerPlacementForPin(
    pin,
    input.overrideHostId,
    pin.resolvedFrom === "effective",
  );
  const byRule = input.overrideHostId === null && pin.honoredSelection === null;
  return {
    ...placement,
    nothingCanTake: byRule && pin.nothingCanTake,
    ownerPending: byRule && !pin.answer.ownerRead,
    thisComputerAllowed: pin.answer.thisComputerAllowed,
  };
}

/**
 * The shared resolution: one pin (however keyed and defaulted), one override,
 * one read client and one FROZEN submit client, one refusal. `pinFollowsEffective`
 * is the pin's own account of whether `effective` answered it - the caller
 * knows the pin's tiers; this function does not re-derive them.
 */
function useComposerPlacementForPin(
  pin: SurfaceHostPin,
  overrideHostId: string | null,
  pinFollowsEffective: boolean,
): ComposerPlacement {
  const resolvedHostId = overrideHostId ?? pin.resolvedHostId;
  // The read client addresses the host the chip is SHOWING: the resolved host
  // when anything but `effective` answered, and the following (ambient) client
  // - which IS the effective host - only when `effective` did, so that reads
  // keep following a derivation move exactly as the chip does. A deposed pin
  // has already re-resolved, so reading `selection` here would point every
  // composer query at the dead machine.
  const hostClient = useHostClientForHostId(
    overrideHostId ?? (pinFollowsEffective ? null : pin.resolvedHostId),
  );
  // The ambient client belongs to a computer the composer did not resolve to.
  const readClient =
    pinFollowsEffective || resolvedHostId !== null ? hostClient : null;
  const submitClient = useHostClientForHostId(resolvedHostId);
  // A caller-NAMED host and a composer's own one do not re-resolve when they
  // die: what the person wrote is for that machine, so submit refuses.
  const namedHostId = overrideHostId ?? pin.honoredSelection;
  const accountId = useAuthStore((state) => state.profile?.userId ?? null);
  const namedHostDead = useSelectionAuthorityStore((state) =>
    namedComputerIsDead(namedHostId, accountId, {
      authorityAttached: state.attached,
      leases: state.leases,
      membership: state.fleetMembership,
    }),
  );
  const directory = useHostDirectoryList();
  const entries = directory.data ?? null;
  const hostLabelFor = useCallback(
    (hostId: string | null) => composerHostLabel(entries, hostId),
    [entries],
  );
  const isPinned = overrideHostId !== null || pin.isPinned;
  const target = useMemo<LandingPlacementTarget>(
    () => ({
      resolvedHostId,
      client: readClient,
      hostLabel: composerHostLabel(entries, resolvedHostId),
      isPinned,
      namedHostDead,
    }),
    [entries, isPinned, namedHostDead, readClient, resolvedHostId],
  );
  const moving = useMovingHost(resolvedHostId);
  const submitTarget = useMemo<LandingPlacementTarget>(
    () => ({ ...target, client: moving ? null : submitClient }),
    [moving, submitClient, target],
  );
  const followsEffective = overrideHostId === null && pinFollowsEffective;
  return { pin, target, submitTarget, hostLabelFor, followsEffective };
}
