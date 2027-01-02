import {
  Coins,
  Download,
  KeyRound,
  Lock,
  MonitorUp,
  SquarePen,
} from "lucide-react";
import {
  usePayerCredits,
  type CreditsVisit,
} from "@/hooks/sandboxes/use-payer-credits";
import { useStagedPayer } from "@/hooks/sandboxes/use-account-credits";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import { useCloudEpicTasksQuery } from "@/hooks/epics/use-cloud-epic-tasks-query";
import { useLiveSecretsQuery } from "@/hooks/environment/use-live-secrets-query";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useSandboxRows } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { useOptionalHostClient } from "@/lib/host";
import { useStagedSandboxInThisWindow } from "@/lib/sandboxes/staged-sandbox-in-window";
import { providerSetUp } from "@/components/onboarding/set-up-personal";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import { useHostsRunningPersonal } from "@/components/settings/environment/use-hosts-running-configuration";
import { useThisComputer } from "@/components/settings/move/this-computer";
import {
  useThisComputersMove,
  type ThisComputersMove,
} from "@/components/settings/move/use-this-computers-move";

const CARDS = [
  {
    id: "provider",
    icon: KeyRound,
    row: GETTING_STARTED.definitions.provider,
    action: "Open Providers",
  },
  {
    id: "task",
    icon: SquarePen,
    row: GETTING_STARTED.definitions.task,
    action: "Start a task",
  },
  {
    id: "secret",
    icon: Lock,
    row: GETTING_STARTED.definitions.secret,
    action: "Open Secrets",
  },
  {
    id: "move",
    icon: MonitorUp,
    row: GETTING_STARTED.definitions.move,
    action: "Move to Personal",
  },
  {
    id: "install",
    icon: Download,
    row: GETTING_STARTED.definitions.install,
    action: "Download",
  },
  {
    id: "credits",
    icon: Coins,
    row: GETTING_STARTED.definitions.credits,
    action: "Add credits",
  },
] as const;

export type GettingStartedCard = (typeof CARDS)[number];
type GettingStartedCardId = GettingStartedCard["id"];

export interface GettingStartedFacts {
  /**
   * `null` while no computer can answer it: providers are a computer's own,
   * and on Traycer cloud with no computer serving nothing can be read.
   */
  readonly providerSetUp: boolean | null;
  readonly hasTask: boolean;
  /** `null` on a computer in no environment: secrets are kept in one. */
  readonly hasSecret: boolean | null;
  /** Two hosts run Personal, computers or sandboxes. */
  readonly hasSecondHost: boolean;
  readonly creditsPayer: AccountContext | null;
  readonly creditsAboveZero: boolean;
  /** Where this computer's own settings stand against Personal. */
  readonly thisComputersMove: ThisComputersMove;
}

/** Everything a card prints, derived once so the markup only reads it. */
export interface CardPresentation {
  readonly done: boolean;
  readonly status: string;
  readonly action: string;
}

export interface GettingStartedEntry {
  readonly credits?: {
    readonly payer: AccountContext;
    readonly visit: CreditsVisit;
  };
  readonly card: GettingStartedCard;
  readonly presentation: CardPresentation;
}

function stepIsDone(
  id: GettingStartedCardId,
  facts: GettingStartedFacts,
): boolean {
  switch (id) {
    case "provider":
      return facts.providerSetUp === true;
    case "task":
      return facts.hasTask;
    case "secret":
      return facts.hasSecret === true;
    case "move":
      return facts.thisComputersMove === "moved";
    case "install":
      return facts.hasSecondHost;
    case "credits":
      return facts.creditsAboveZero;
  }
}

/**
 * Whether a card is shown at all. Four are conditional, each on a fact about
 * whether the step EXISTS for this person, or can be judged, rather than
 * whether it is done: credits while a sandbox is staged in this window and
 * this app may lead to buying some,
 * providers while a computer can say what is set up, the secret unless the
 * serving computer is in no environment, and the move while this computer can
 * say where its settings stand - a card nobody can finish would hold the
 * checklist open for ever. A computer that runs a team's settings (`team`) has
 * no move to offer, so it shows no move card.
 */
function cardApplies(
  card: GettingStartedCard,
  facts: GettingStartedFacts,
): boolean {
  if (card.id === "credits") return facts.creditsPayer !== null;
  if (card.id === "provider") return facts.providerSetUp !== null;
  if (card.id === "secret") return facts.hasSecret !== null;
  if (card.id === "move") {
    const move = facts.thisComputersMove;
    return move === "not_moved" || move === "moving" || move === "moved";
  }
  return true;
}

export function gettingStartedVisibleCards(
  facts: GettingStartedFacts,
): readonly GettingStartedCard[] {
  return CARDS.filter((card) => cardApplies(card, facts));
}

function cardPresentation(
  card: GettingStartedCard,
  facts: GettingStartedFacts,
): CardPresentation {
  const done = stepIsDone(card.id, facts);
  return {
    done,
    status: done ? "Complete" : "Not started",
    action: card.action,
  };
}

interface GettingStartedSnapshot extends GettingStartedFacts {
  readonly creditsVisit: CreditsVisit;
}

/** One entry per visible card, everything a card prints already derived. */
function gettingStartedEntries(
  facts: GettingStartedSnapshot,
): readonly GettingStartedEntry[] {
  return gettingStartedVisibleCards(facts).map((card) => ({
    card,
    presentation: cardPresentation(card, facts),
    credits:
      card.id === "credits" && facts.creditsPayer !== null
        ? { payer: facts.creditsPayer, visit: facts.creditsVisit }
        : undefined,
  }));
}

/**
 * Every fact the first steps are judged on.
 */
export function useGettingStartedFacts(): GettingStartedSnapshot {
  const client = useOptionalHostClient();
  const providers = useProvidersListForClient(client, {
    enabled: client !== null,
    subscribed: true,
  });
  // The serving computer's own environment, a team's on a team computer. With
  // no computer serving, Personal's id from the account's environment list,
  // which the cloud answers alone: secrets are a cloud record either way.
  const hostId = useRequesterHostId(client);
  const ownEnvironment = useHostOwnEnvironment(client, hostId, hostId !== null);
  const personal = usePersonalEnvironment(hostId === null);
  const environment = hostId === null ? personal : ownEnvironment;
  const secrets = useLiveSecretsQuery({
    environmentId: environment.environmentId,
    secretId: null,
    enabled: environment.resolved,
  });
  const { tasks } = useCloudEpicTasksQuery(LIST_CLOUD_TASKS_REQUEST, {
    enabled: true,
  });
  // Complete once a second host runs Personal: the hosts Personal reaches, not
  // the account's host list. A sandbox counts once the sandbox list says it is
  // not the Automations host, which no person sets up.
  const running = useHostsRunningPersonal(true);
  const sandboxes = useSandboxRows().data ?? [];
  const countedSandboxIds = new Set(
    sandboxes
      .filter((sandbox) => sandbox.kind !== "automation")
      .map((sandbox) => sandbox.hostId),
  );
  const countedHosts = running.hosts.filter(
    (host) => host.kind === "personal" || countedSandboxIds.has(host.hostId),
  );
  const stagedPayer = useStagedPayer(useStagedSandboxInThisWindow(), sandboxes);
  const creditsPayer = useBuyingOffer() === "link" ? stagedPayer : null;
  const { figure, visit } = usePayerCredits(creditsPayer, null);
  // The move is about THIS computer, not the host this window happens to be
  // bound to: it is the computer whose settings the card offers to move, and
  // the one the sheet the card opens is for.
  const computer = useThisComputer();
  const thisComputersMove = useThisComputersMove(computer, true);
  return {
    providerSetUp: providers.computerNeeded
      ? null
      : providers.data !== undefined && providerSetUp(providers.data.providers),
    hasTask: tasks.length > 0,
    hasSecret: ownEnvironment.local
      ? null
      : secrets.data !== undefined && secrets.data.length > 0,
    hasSecondHost: countedHosts.length >= 2,
    creditsPayer,
    creditsVisit: visit,
    creditsAboveZero: (figure?.remainingMc ?? 0) > 0,
    thisComputersMove,
  };
}

/**
 * The checklist as every surface reads it: one entry per visible card, plus
 * the "n of m" over those cards.
 */
export function useGettingStartedChecklist(): {
  readonly entries: readonly GettingStartedEntry[];
  readonly complete: number;
  readonly guideCount: number;
} {
  const facts = useGettingStartedFacts();
  const entries = gettingStartedEntries(facts);
  const complete = entries.filter((entry) => entry.presentation.done).length;
  return {
    entries,
    complete,
    guideCount: entries.length,
  };
}
