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
import type { SandboxSetupVersion } from "./sandbox-setup-account";
import { SandboxSetupFooterButton } from "./sandbox-setup-card-footer";
import { SandboxSetupError } from "./sandbox-setup-cards";
import {
  sandboxSetupUsualWords,
  type SandboxSetupBuildRun,
} from "./sandbox-setup-image-status";
import { sandboxSetupRunningChanges } from "./sandbox-setup-tool-changes";
import type { SavedSetupActions } from "./use-saved-setup-actions";

interface SavedFooterProps {
  readonly environmentId: string;
  readonly actions: SavedSetupActions;
  /** The saved setup, which going back leaves. */
  readonly version: SandboxSetupVersion | null;
  /** The version running sandboxes have now, if any. */
  readonly inUseId: string | null;
  readonly usual: SandboxSetupBuildRun | null;
}

/** A saved setup's ways on: the bot's fix, and the setup before it. */
export function SandboxSetupSavedFooter(
  props: SavedFooterProps & {
    /** The build to fix, and the bot to ask; `null` with nothing to ask. */
    readonly fix: {
      readonly build: SandboxSetupBuild;
      readonly ask: AskSandboxSetupBot;
    } | null;
  },
) {
  const { environmentId, fix } = props;
  const { goBack } = props.actions;
  const footer = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [askedBuildId, setAskedBuildId] = useState<string | null>(null);
  if (fix === null && goBack === null) return null;
  const confirm = (next: boolean) => {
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
          {fix === null ? null : (
            <AskBotToFix
              environmentId={environmentId}
              build={fix.build}
              ask={fix.ask}
              asked={askedBuildId === fix.build.buildId}
              onAsked={() => setAskedBuildId(fix.build.buildId)}
            />
          )}
          {goBack === null ? null : (
            <SandboxSetupFooterButton
              action={{
                label: "Go back to the previous setup",
                onPress: () => confirm(true),
                working: false,
                disabled: props.actions.sending !== null,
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

/** Asked once for a build: a second message would only repeat the first. */
function AskBotToFix(props: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild;
  readonly ask: AskSandboxSetupBot;
  readonly asked: boolean;
  readonly onAsked: () => void;
}) {
  const { askToFix, isPending, isError } = useAskBotToFixSetup(
    props.environmentId,
    props.ask,
  );
  return (
    <>
      {isError ? (
        <div className="basis-full">
          <SandboxSetupError operation="ask" />
        </div>
      ) : null}
      <SandboxSetupFooterButton
        action={{
          label: "Ask the bot to fix",
          onPress: () => askToFix(props.build, props.onAsked),
          working: isPending,
          disabled: isPending || props.asked,
        }}
        variant="default"
        className={REQUEST_PRIMARY_TARGET}
      />
    </>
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
        }}
        variant="outline"
        className={REQUEST_TARGET}
      />
      <SandboxSetupFooterButton
        action={{
          label: "Keep this setup",
          onPress: props.onKeep,
          working: false,
          disabled: actions.sending === "goBack",
        }}
        variant="ghost"
        className={REQUEST_TARGET}
      />
    </>
  );
}

/** What going back to `to` does to the sandboxes running now. */
function useRunningEffect(
  props: Pick<SavedFooterProps, "environmentId" | "version" | "inUseId">,
  to: SandboxSetupBuild,
  when: string,
): string {
  const { environmentId, version } = props;
  const onSandbox = useSetupSandboxHere({ environmentId, os: to.os }) !== null;
  const previous = useSandboxSetupVersion(environmentId, to.versionId).data
    ?.version;
  if (props.inUseId === to.versionId)
    return "Running sandboxes keep the tools they have.";
  let here = "";
  if (
    onSandbox &&
    version !== null &&
    previous !== undefined &&
    "content" in previous
  ) {
    const changes = sandboxSetupRunningChanges(
      previous.content.card,
      version.content.card,
    );
    if (changes.kind === "replaces")
      here = `, this one to ${listWords(changes.tools.map(({ tool, to: next }) => `${tool} ${next}`))}`;
  }
  return `Running sandboxes switch back ${when}${here}.`;
}
