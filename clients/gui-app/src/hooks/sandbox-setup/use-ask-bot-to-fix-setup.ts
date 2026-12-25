import { useLayoutEffect, useRef, useState } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSetupFixFilePreparation } from "@/hooks/sandbox-setup/use-setup-fix-file-preparation";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { promptWithFileContent } from "@/lib/composer/file-attachments";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import {
  readSetupFixLog,
  type SandboxSetupFixLog,
} from "@/lib/sandboxes/sandbox-setup-fix-file";

/** Goes out as the person's own message, with the build's log after it. */
const fixPrompt =
  "This setup's image did not build. Its log is attached. Fix the setup and propose it again.";

/**
 * What became of a prompt. `elsewhere` leaves nothing to say here: it went to
 * a new chat, or the person turned down the chat's own question.
 */
type AskedSandboxSetupBot = "taken" | "refused" | "elsewhere";

/** The way to ask the bot that wrote a setup. */
export interface AskSandboxSetupBot {
  /** A promise where the chat has to see to the log or ask the person first. */
  readonly send: (
    prompt: string,
    log: SandboxSetupFixLog | null,
  ) => AskedSandboxSetupBot | Promise<AskedSandboxSetupBot>;
  /**
   * The host its chat runs on, which must hold a log before a message names
   * it. `null` for a new chat, whose own send delivers it.
   */
  readonly chatHostId: string | null;
  /** Why it can't be asked right now, or `null` while it can. */
  readonly offReason: string | null;
}

/**
 * Asks the bot to fix a build, once its log is ready and only if the caller is
 * still mounted then. A second press drops the first one's message.
 */
export function useAskBotToFixSetup(input: {
  readonly environmentId: string;
  readonly build: SandboxSetupBuild | undefined;
  /** `null` while there is no way to ask it. */
  readonly ask: AskSandboxSetupBot | null;
}) {
  const { environmentId, build, ask } = input;
  const { auth } = useSandboxSetupIdentity();
  const client = useHostClientForHostId(ask?.chatHostId ?? null);
  const prepare = useSetupFixFilePreparation();
  // The chat moves on while the log is read, so the message goes out by the
  // way there is by then.
  const latestAsk = useRef(ask);
  useLayoutEffect(() => {
    latestAsk.current = ask;
  });
  const [last, setLast] = useState<{
    readonly buildId: string;
    readonly outcome: AskedSandboxSetupBot;
  } | null>(null);
  const [answerDue, setAnswerDue] = useState(false);
  const fix = usePressCapturedMutation(
    () => {
      if (auth === null || ask === null)
        throw new Error("Could not load setup.");
      return { auth, chatHostId: ask.chatHostId, client };
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "ask-to-fix"),
      mutationFn: async (failed: SandboxSetupBuild, pressed) => {
        const log = await readSetupFixLog(pressed.auth, environmentId, failed);
        const { chatHostId: hostId } = pressed;
        if (hostId === null) return log;
        if (pressed.client === null) throw new Error("Could not load setup.");
        await prepare(
          log.source,
          promptWithFileContent(fixPrompt, log.attrs),
          { hostId, client: pressed.client },
          () => true,
        );
        return log;
      },
    },
  );
  const askToFix = (failed: SandboxSetupBuild) => {
    const settle = (outcome: AskedSandboxSetupBot) =>
      setLast({ buildId: failed.buildId, outcome });
    setLast(null);
    fix.mutate(failed, {
      onSuccess: (log) => {
        const asked = latestAsk.current?.send(fixPrompt, log) ?? "refused";
        if (typeof asked === "string") settle(asked);
        else {
          setAnswerDue(true);
          void asked.then(settle).finally(() => setAnswerDue(false));
        }
      },
      onError: () => settle("refused"),
    });
  };
  const isPending = fix.isPending || answerDue;
  const outcome =
    last !== null && last.buildId === build?.buildId ? last.outcome : null;
  return {
    /** `null` with nothing for the bot to fix, or no way to ask it. */
    askToFix:
      build?.failureKind === "script" && ask !== null
        ? () => askToFix(build)
        : null,
    isPending,
    /** What became of the last ask, where it was about `build`. */
    outcome,
    /** Why it can't be asked right now, while an ask is still to be made. */
    offReason:
      isPending || outcome === "taken" ? null : (ask?.offReason ?? null),
  };
}
