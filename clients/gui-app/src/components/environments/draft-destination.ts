import { useLiveDraftTarget } from "./use-live-draft-target";
import type { LandingComposerPlacement } from "@/hooks/host/use-composer-placement";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { createContext } from "react";
import type { TaskHome } from "./task-environment-context";

export interface DraftDestination {
  readonly home: TaskHome;
  readonly readers: "self" | "everyone" | number;
  readonly payer: string | null;
  readonly computer: string;
  readonly sandbox: {
    readonly name: string;
    readonly price?: string;
    readonly remaining?: number | null;
    readonly used: number;
    readonly limit: number | null;
  } | null;
  readonly refusal: { readonly contacts: string } | null;
  readonly previous: TaskHome | null;
}

export interface DraftTarget {
  readonly candidateHostIds?: ReadonlySet<string> | null;
  readonly missingHome?: boolean;
  readonly waiting?: boolean;
  readonly failed?: boolean;
  readonly preview: DraftDestination;
  readonly choices: readonly TaskHome[];
  readonly choose: (id: string) => void;
}

export const CurrentDraftTarget = createContext<DraftTarget | null>(null);

function canSend(target: DraftTarget | null) {
  if (!target) return true;
  const { home, refusal, sandbox } = target.preview;
  return (
    !refusal &&
    home.capabilities.includes("createWork") &&
    (!sandbox || home.capabilities.includes("createSandbox"))
  );
}
export function useDraftTarget({
  draftId,
  draftWait,
  ownerReadPending,
  placement,
  staged,
}: {
  draftId: string | null;
  draftWait: string | null;
  ownerReadPending: boolean;
  placement: LandingComposerPlacement;
  staged: StagedSandbox | null;
}) {
  const live = useLiveDraftTarget({
    draftId,
    placement,
    staged,
  });
  const target = live.target;
  const rights = target?.preview.home.capabilities;
  const canCreateSandbox =
    rights === undefined || rights.includes("createSandbox");
  const limited = live.blocked || !canSend(target);
  return {
    target,
    limited,
    sandboxAvailable:
      !(live.scoped && staged?.target.kind === "new") &&
      !ownerReadPending &&
      !limited &&
      canCreateSandbox,
    sendAvailable: draftWait === null && !limited,
  };
}
