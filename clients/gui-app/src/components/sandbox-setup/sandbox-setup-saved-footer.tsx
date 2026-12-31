import { useRef, useState } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
  REQUEST_TARGET,
} from "@/components/chat/segments/request-look";
import {
  useAskBotToFixSetup,
  type AskSandboxSetupBot,
} from "@/hooks/sandbox-setup/use-ask-bot-to-fix-setup";
import { useSandboxSetupVersion } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSetupSandboxHere } from "@/hooks/sandbox-setup/use-sandbox-setup-sandboxes";
import { cn } from "@/lib/utils";
import { listWords } from "@/lib/task-move/task-move-overview";
import { SandboxSetupFooterButton } from "./sandbox-setup-card-footer";
import { SandboxSetupError } from "./sandbox-setup-cards";
import {
  sandboxSetupUsualWords,
  type SandboxSetupBuildRun,
} from "./sandbox-setup-image-status";
import { sandboxSetupRunningWords } from "./sandbox-setup-tool-changes";
import { useSandboxSetupRunningChanges } from "./use-sandbox-setup-save-facts";
import type { SavedSetupActions } from "./use-saved-setup-actions";

interface SavedFooterProps {
  readonly environmentId: string;
  readonly actions: SavedSetupActions;
  /** The saved setup, as a sentence names it: "v4" or "this setup". */
  readonly name: string;
  /** The version running sandboxes have now, if any. */
  readonly inUseId: string | null;
  readonly usual: SandboxSetupBuildRun | null;
}

/** A saved setup's ways on: the bot's fix, and the setup before it. */
export function SandboxSetupSavedFooter(
  props: SavedFooterProps & {
    /** The saved setup's own build. */
    readonly build: SandboxSetupBuild | undefined;
    /** `null` with no bot to ask. */
    readonly ask: AskSandboxSetupBot | null;
  },
) {
  const { goBack } = props.actions;
  // Held here, so that an ask outlives its button and its answer is shown.
  const { askToFix, isPending, outcome, offReason } =
    useAskBotToFixSetup(props);
  const footer = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  if (askToFix === null && goBack === null && outcome !== "refused")
    return null;
  const confirm = (next: boolean) => {
    goBack?.forget();
    // The pressed button goes, and focus would go with it.
    footer.current?.focus({ preventScroll: true });
    setConfirming(next);
  };
  return (
    <div
      ref={footer}
      tabIndex={-1}
      className="flex w-full flex-wrap items-center gap-2 pt-1 outline-none"
    >
      {goBack !== null && confirming ? (
        <GoBackConfirm
          {...props}
          goBack={goBack}
          onKeep={() => confirm(false)}
        />
      ) : (
        <>
          {outcome === "refused" ? (
            <div className="basis-full">
              <SandboxSetupError operation="ask" />
            </div>
          ) : null}
          {askToFix === null ? null : (
            <SandboxSetupFooterButton
              action={{
                label: "Ask the bot to fix",
                onPress: askToFix,
                working: isPending,
                // Once for a build: a second message would repeat the first.
                disabled: isPending || outcome === "taken",
                offReason,
              }}
              variant="default"
              className={REQUEST_PRIMARY_TARGET}
            />
          )}
          {goBack === null ? null : (
            <SandboxSetupFooterButton
              action={{
                label: "Go back to the previous setup",
                onPress: () => confirm(true),
                working: false,
                disabled: props.actions.sending !== null || isPending,
                offReason: null,
              }}
              variant="ghost"
              className={cn(REQUEST_END_TARGET, "@max-md:basis-full")}
            />
          )}
        </>
      )}
    </div>
  );
}

/** What going back does and costs, before anything happens. */
function GoBackConfirm(
  props: SavedFooterProps & {
    readonly goBack: NonNullable<SavedSetupActions["goBack"]>;
    readonly onKeep: () => void;
  },
) {
  const { goBack, usual, actions } = props;
  const reusable = goBack.to.imageReusable === true;
  const running = useRunningEffect(
    props,
    goBack.to,
    reusable ? "straight away" : "when it is ready",
  );
  let cost = "Its image is built again.";
  if (reusable)
    cost =
      "Its image already exists, so nothing is built and it costs nothing.";
  else if (usual !== null)
    cost = `Its image is built again: ${sandboxSetupUsualWords(usual)}.`;
  return (
    <>
      <p className="basis-full text-ui-xs wrap-anywhere">
        <span className="font-medium">Go back to the previous setup?</span>{" "}
        {cost} {running}
      </p>
      {actions.failed === "goBack" ? (
        <div className="basis-full">
          <SandboxSetupError operation="goBack" />
        </div>
      ) : null}
      <SandboxSetupFooterButton
        action={{
          label: "Go back",
          onPress: goBack.send,
          working: actions.sending === "goBack",
          disabled: actions.sending !== null,
          offReason: null,
        }}
        variant="outline"
        className={REQUEST_TARGET}
      />
      <SandboxSetupFooterButton
        action={{
          label: `Keep ${props.name}`,
          onPress: props.onKeep,
          working: false,
          disabled: actions.sending === "goBack",
          offReason: null,
        }}
        variant="ghost"
        className={REQUEST_TARGET}
      />
    </>
  );
}

/** What going back to `to` does to the sandboxes running now. */
function useRunningEffect(
  props: Pick<SavedFooterProps, "environmentId" | "inUseId">,
  to: SandboxSetupBuild,
  when: string,
): string {
  const { environmentId, inUseId } = props;
  const onSandbox = useSetupSandboxHere({ environmentId, os: to.os }) !== null;
  const previous = useSandboxSetupVersion(environmentId, to.versionId).data
    ?.version;
  const changes = useSandboxSetupRunningChanges({
    environmentId,
    setup: previous !== undefined && "content" in previous ? previous : null,
    inUseId,
  });
  if (inUseId === to.versionId || sandboxSetupRunningWords(changes) === null)
    return "Running sandboxes keep the tools they have.";
  if (changes.kind === "unknown")
    return "Running sandboxes then use that setup's tools.";
  const here =
    onSandbox && changes.kind === "replaces"
      ? `, this one to ${listWords(changes.tools.map(({ tool, to: next }) => `${tool} ${next}`))}`
      : "";
  return `Running sandboxes switch back ${when}${here}.`;
}
