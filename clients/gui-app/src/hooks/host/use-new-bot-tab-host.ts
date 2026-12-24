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
import { useHostBinding } from "@/lib/host";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  isSurfacePinDeposed,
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
  /** The host chosen for the task's next bot, while it can serve. */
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
    taskPin: pin !== null && !isSurfacePinDeposed(pin, fleet) ? pin : null,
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
    current.chosenBy === "rule" &&
    rule.taskPin === null &&
    !rule.answer.ownerRead;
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
 * for is on its way to this draft.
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

function staysPut(
  current: DraftPlace,
  occupied: boolean,
  answer: NewBotHostAnswer,
): boolean {
  if (current.chosenBy === "hold")
    return occupied && current.hostId !== answer.foreignHostId;
  return current.chosenBy === "person";
}

/** Where the draft goes by itself now, `null` while it stays as it is. */
function nextPlace(input: {
  readonly rule: NewBotTabHost;
  readonly current: DraftPlace;
  readonly occupied: boolean;
  /** A folder or a model of the host shown was chosen for it. */
  readonly choseThere: boolean;
  readonly awaitsSandbox: boolean;
}): DraftPlace | null {
  const { rule, current, occupied, choseThere, awaitsSandbox } = input;
  const { answer, taskPin, hostsKnown } = rule;
  if (staysPut(current, occupied, answer)) return null;
  if (occupied && !awaitsSandbox) {
    if (taskPin !== null) return { hostId: taskPin, chosenBy: "person" };
    if (
      answer.hostId !== null &&
      (answer.settled || (choseThere && answer.holdable))
    )
      return { hostId: answer.hostId, chosenBy: "hold" };
  }
  const hostId =
    taskPin ?? answer.hostId ?? (hostsKnown ? POOL_HOST_ID : current.hostId);
  return current.chosenBy === "rule" && hostId === current.hostId
    ? null
    : { hostId, chosenBy: "rule" };
}
