import { useEffect, useSyncExternalStore } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  draftAwaitsSandbox,
  subscribeSandboxStarts,
} from "@/components/host/sandbox-starts";
import {
  findHostOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useNewBotHost } from "@/hooks/host/use-new-bot-host";
import { useSurfacePinFleet } from "@/hooks/host/use-surface-host-pin";
import {
  composerHostLabel,
  hostNotConnectedLine,
} from "@/lib/composer/landing-placement";
import type { NewBotHostAnswer } from "@/lib/composer/new-bot-host";
import { taskPinStands } from "@/lib/composer/composer-host-snapshot";
import { useHostBinding } from "@/lib/host";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  chatDraftOccupied,
  type ChatDraft,
  type DraftHostChooser,
} from "@/stores/task-bots/chat-draft-store";

/** What decides the host of a task's New bot tab while nobody picked one. */
export interface NewBotTabHost {
  readonly answer: NewBotHostAnswer;
  /** The host chosen for the task's next bot, also while it is down. */
  readonly taskPin: string | null;
  /** Every host of the account is known: finding none is an answer. */
  readonly hostsKnown: boolean;
  readonly hosts: readonly HostScopeOption[];
}

export function useNewBotTabHost(epicId: string): NewBotTabHost {
  const answer = useNewBotHost(epicId, false);
  const { hosts } = useHostOptions();
  const fleet = useSurfacePinFleet();
  const pin = useSurfaceHostSelectionStore(
    (state) => state.selections[newBotSurfaceKey(epicId)] ?? null,
  );
  return {
    answer,
    taskPin: pin !== null && taskPinStands(pin, fleet) ? pin : null,
    hostsKnown: fleet.authorityAttached && fleet.membership?.complete === true,
    hosts,
  };
}

/** Why Send waits on the host a New bot tab names. */
export function newBotTabHostHint(
  hosts: readonly HostScopeOption[],
  hostId: string,
): string {
  if (hostId === POOL_HOST_ID) return "Select a host";
  return hostNotConnectedLine(
    findHostOption(hosts, hostId)?.name ?? composerHostLabel(null, hostId),
  );
}

interface DraftPlace {
  readonly hostId: string;
  readonly chosenBy: DraftHostChooser;
}

/** Whether a draft's host holds Send, and the reason to say. */
export function draftHostHold(
  rule: NewBotTabHost | null,
  current: DraftPlace,
  unavailable: boolean,
): { readonly held: boolean; readonly hint: string | null } {
  if (rule === null) return { held: unavailable, hint: null };
  // This machine is shown while its owner is still being read.
  const ownerPending =
    (current.chosenBy === "rule" &&
      rule.taskPin === null &&
      !rule.answer.ownerRead) ||
    (current.chosenBy === "hold" &&
      current.hostId === rule.answer.ownerUnreadHostId);
  return {
    held: unavailable || ownerPending,
    hint: unavailable ? newBotTabHostHint(rule.hosts, current.hostId) : null,
  };
}

/**
 * Keeps a New bot tab on the host the task's next bot starts on, until the
 * person picks one. A draft with something in it takes the task's pin as the
 * person's pick, or holds the rule's answer once that is settled; an emptied
 * one lets a held host go. Nothing is held while a sandbox the person asked
 * for is on its way to this draft, and a draft with something in it waits for
 * that on the host it is on.
 */
export function useFollowNewBotHost(input: {
  readonly draft: ChatDraft;
  /** The box as last typed, ahead of the saved draft. */
  readonly content: JsonContent;
  /** `null` for a thread, whose host only a person changes. */
  readonly rule: NewBotTabHost | null;
  readonly current: DraftPlace;
  /** The draft is being sent, or could not be saved. */
  readonly paused: boolean;
  readonly place: (hostId: string, chosenBy: DraftHostChooser) => void;
}): void {
  const { draft, content, rule, current, paused, place } = input;
  const { epicId, id: draftId } = draft;
  const auth = useHostBinding()?.auth ?? null;
  const awaitsSandbox = useSyncExternalStore(subscribeSandboxStarts, () =>
    draftAwaitsSandbox(auth, epicId, draftId),
  );
  const settled = draft.submission !== null || draft.destination !== null;
  const next =
    rule === null || paused || settled
      ? null
      : nextPlace({
          rule,
          current,
          occupied: chatDraftOccupied(draft, content),
          choseThere: draft.settings !== null || draft.workspace !== null,
          awaitsSandbox,
        });
  const nextHostId = next?.hostId ?? null;
  const chosenBy = next?.chosenBy ?? null;
  const lifetime = captureAccountWriteLifetime();
  useEffect(() => {
    if (
      nextHostId === null ||
      chosenBy === null ||
      !accountWriteLifetimeCurrent(lifetime)
    )
      return;
    if (chosenBy === "person") {
      const pins = useSurfaceHostSelectionStore.getState();
      const pinKey = newBotSurfaceKey(epicId);
      // Another draft of the task took it in this commit.
      if (pins.selections[pinKey] !== nextHostId) return;
      pins.setSelection(pinKey, null);
    }
    place(nextHostId, chosenBy);
  }, [chosenBy, epicId, lifetime, nextHostId, place]);
}

interface PlaceFacts {
  readonly rule: NewBotTabHost;
  readonly current: DraftPlace;
  readonly occupied: boolean;
  /** A folder or a model of the host shown was chosen for it. */
  readonly choseThere: boolean;
  readonly awaitsSandbox: boolean;
}

/** The host shown is a real one, and the task may use it as far as is known. */
function mayStay(current: DraftPlace, answer: NewBotHostAnswer): boolean {
  return (
    current.hostId !== POOL_HOST_ID && current.hostId !== answer.foreignHostId
  );
}

function staysPut(facts: PlaceFacts): boolean {
  const { rule, current, occupied, awaitsSandbox } = facts;
  if (current.chosenBy === "person") return true;
  if (!occupied || !mayStay(current, rule.answer)) return false;
  return (
    current.chosenBy === "hold" || (awaitsSandbox && rule.taskPin === null)
  );
}

/** The host a draft with something in it keeps from now on, once there is one. */
function hostToHold(facts: PlaceFacts): string | null {
  const { current, choseThere } = facts;
  const { answer } = facts.rule;
  // Its folders and its model are of the host shown.
  if (
    choseThere &&
    answer.hostId !== current.hostId &&
    mayStay(current, answer)
  )
    return current.hostId;
  return answer.settled || (choseThere && answer.holdable)
    ? answer.hostId
    : null;
}

/** Where the draft goes by itself now, `null` while it stays as it is. */
function nextPlace(facts: PlaceFacts): DraftPlace | null {
  if (staysPut(facts)) return null;
  const { rule, current, occupied, awaitsSandbox } = facts;
  const { answer, taskPin, hostsKnown } = rule;
  if (occupied && !awaitsSandbox) {
    if (taskPin !== null) return { hostId: taskPin, chosenBy: "person" };
    const heldHostId = hostToHold(facts);
    if (heldHostId !== null) return { hostId: heldHostId, chosenBy: "hold" };
  }
  const hostId =
    taskPin ?? answer.hostId ?? (hostsKnown ? POOL_HOST_ID : current.hostId);
  return current.chosenBy === "rule" && hostId === current.hostId
    ? null
    : { hostId, chosenBy: "rule" };
}
