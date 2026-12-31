import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  HOST_SANDBOX_STATE_WORDS,
  hostSandboxStateWord,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { stagedSandboxFallbackName } from "@/components/composer/use-staged-sandbox-send";
import { ComposerRowLead } from "@/components/home/composer/composer-workspace-mode-row";
import { useSandboxRow } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useStartPageStagedSandbox } from "@/hooks/sandboxes/use-start-page-opening";
import {
  useStagedSandbox,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";

/**
 * The computer an opening chat waits for, under its box: drawn as the chat's
 * own computer picker will be, which there is no chat to use on yet.
 */
export function OpeningSendHostRow(props: {
  readonly sendId: string;
}): ReactNode {
  const { sendId } = props;
  const send = usePendingSandboxSendStore((state) =>
    Object.hasOwn(state.sends, sendId) ? state.sends[sendId] : null,
  );
  const observedStage = useStagedSandbox(pendingSendSurfaceKey(sendId));
  const stage = observedStage ?? send?.stopStage ?? null;
  const row = useSandboxRow(
    "id",
    stageSandboxId(stage) ?? send?.dispatch?.delivery.sandboxId ?? null,
    true,
  );
  if (send === null) return null;
  const stagedName = stage?.target.name ?? "";
  const name =
    row?.displayName ??
    (stagedName.length > 0 ? stagedName : stagedSandboxFallbackName(send.text));
  return (
    <OpeningHostRow
      name={name}
      state={stateWord(row, stage, send.stopRequested === true)}
    />
  );
}

/** The computer a Start page's first message waits for, before it has a task. */
export function StartPageHostRow(props: {
  readonly surfaceKey: string;
  readonly draftId: string;
  /** The computer its task's create went to, once the stage is gone. */
  readonly hostId: string | null;
  readonly stopRequested: boolean;
}): ReactNode {
  const { surfaceKey, draftId, hostId, stopRequested } = props;
  const stage = useStartPageStagedSandbox(surfaceKey, draftId);
  const sandboxId = stageSandboxId(stage);
  const staged = useSandboxRow("id", sandboxId, true);
  const sentTo = useSandboxRow("hostId", hostId, true);
  const row = sentTo ?? staged;
  const name = row?.displayName ?? stage?.target.name ?? "";
  if (name.length === 0) return null;
  return (
    <OpeningHostRow name={name} state={stateWord(row, stage, stopRequested)} />
  );
}

function OpeningHostRow(props: {
  readonly name: string;
  readonly state: string;
}): ReactNode {
  return (
    <ComposerRowLead eye={null}>
      <div
        className="w-fit max-w-[min(50cqw,50vw)] min-w-0 flex-[0_1_auto] overflow-hidden"
        data-testid="opening-send-host"
      >
        <div className="flex h-auto w-fit max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-transparent px-1.5 py-1 text-ui text-muted-foreground">
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-ui-sm font-medium">
              {props.name}
            </span>
            <span className="shrink-0 text-ui-xs whitespace-nowrap">
              {props.state}
            </span>
          </span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0" />
        </div>
      </div>
    </ComposerRowLead>
  );
}

function stageSandboxId(stage: StagedSandbox | null): string | null {
  if (stage === null) return null;
  if (stage.createdSandboxId !== null) return stage.createdSandboxId;
  return stage.target.kind === "existing" ? stage.target.sandboxId : null;
}

/**
 * The computer's own state once it is there, and until then the start's. A
 * Stop is said from its press, before the list has the new state.
 */
function stateWord(
  row: SandboxSummary | undefined,
  stage: StagedSandbox | null,
  stopRequested: boolean,
): string {
  const failure = stage?.failure ?? null;
  if (stopRequested && failure === null)
    return HOST_SANDBOX_STATE_WORDS.stopping;
  if (row !== undefined && row.state !== "creating")
    return hostSandboxStateWord(row.state);
  switch (failure?.kind) {
    case undefined:
    case "timed-out":
    case "rested":
      return HOST_SANDBOX_STATE_WORDS.starting;
    case "failed":
      return HOST_SANDBOX_STATE_WORDS.failed;
    default:
      return "Not started";
  }
}
