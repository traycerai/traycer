import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import type { SandboxBooking } from "@traycer/protocol/host/sandbox-booking";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { installHostLandingDraft } from "@/hooks/host/use-start-host-landing-draft";
import { restingTargetFor } from "@/hooks/sandboxes/use-task-sandbox-placement";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import {
  macSetupTarget,
  type MacSetupTarget,
} from "@/lib/sandboxes/mac-setup-task";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";

type SheetChoice = Exclude<MacSetupTarget, { kind: "sandbox" }>;
export interface MacSetupSheetRequest {
  readonly os: "macos";
  readonly environmentId: string;
  readonly payer: SandboxBooking["payer"];
  readonly choice: SheetChoice;
  readonly message: string;
}

function installStoppedDraft(
  host: HostScopeOption,
  message: string,
): string | null {
  const target = restingTargetFor(host);
  if (target?.verb !== "start") return null;
  const id = allocateLandingDraftId();
  const installed = useLandingDraftStore.getState().installLandingDraft({
    id,
    content: plainTextPromptContent(message),
    selection: null,
    lastTouchedAt: Date.now(),
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: { target, clientRequestId: null },
    namedHostId: null,
    durability: "in-memory",
  });
  if (!installed) return null;
  useStagedSandboxStore.getState().stage(landingDraftOwnSurfaceKey(id), target);
  return id;
}

/** A stopped Mac belongs to this draft's stage. Send handles its wake. */
export function openMacSetupTask(input: {
  readonly environmentId: string;
  readonly payer: SandboxBooking["payer"];
  readonly target: MacSetupTarget;
  readonly readHosts: () => readonly HostScopeOption[];
  readonly openDraft: (id: string) => void;
  readonly openSheet: (request: MacSetupSheetRequest) => void;
}): void {
  const { target, environmentId, payer } = input;
  const message = "Set up this environment.";
  if (target.kind !== "sandbox") {
    input.openSheet({
      os: "macos",
      environmentId,
      payer,
      choice: target,
      message,
    });
    return;
  }
  const { row } = target;
  const host = input.readHosts().find((entry) => entry.hostId === row.hostId);
  const live = host?.sandbox?.summary;
  if (
    !host ||
    !live ||
    host.health.state === "removed" ||
    host.sandbox.frozen ||
    !sameMac(row, live)
  )
    return;
  const current = macSetupTarget({
    environmentId,
    payer,
    now: Date.now(),
    list: { sandboxes: [live] },
    offers: undefined,
  });
  if (current?.kind !== "sandbox") return;
  const id =
    live.state === "stopped"
      ? installStoppedDraft(host, message)
      : installHostLandingDraft({
          hostId: live.hostId,
          content: plainTextPromptContent(message),
          requirePublishedLease: true,
          restoreWorkspace: false,
        });
  if (id !== null) input.openDraft(id);
}

export function sameMac(row: SandboxSummary, live: SandboxSummary): boolean {
  return (
    live.id === row.id &&
    live.hostId === row.hostId &&
    live.displayName === row.displayName &&
    live.booking?.bookingId === row.booking?.bookingId &&
    live.booking?.generation === row.booking?.generation
  );
}
