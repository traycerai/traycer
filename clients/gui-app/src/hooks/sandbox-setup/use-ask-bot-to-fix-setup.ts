import { useLayoutEffect, useRef } from "react";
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

/** The way to ask the bot that wrote a setup. */
export interface AskSandboxSetupBot {
  /**
   * Says whether its chat took the prompt: one that opens a new chat instead
   * is not taken here.
   */
  readonly send: (prompt: string, log: SandboxSetupFixLog | null) => boolean;
  /**
   * The host its chat runs on, which must hold a log before a message names
   * it. `null` for a new chat, whose own send delivers it.
   */
  readonly chatHostId: string | null;
}

/**
 * Asks the bot to fix a build, once its log is ready and only if the caller is
 * still mounted then. A second press drops the first one's message.
 */
export function useAskBotToFixSetup(
  environmentId: string,
  ask: AskSandboxSetupBot,
) {
  const { auth } = useSandboxSetupIdentity();
  const client = useHostClientForHostId(ask.chatHostId);
  const prepare = useSetupFixFilePreparation();
  // The chat moves on while the log is read, so the message goes out by the
  // way there is by then.
  const latestAsk = useRef(ask);
  useLayoutEffect(() => {
    latestAsk.current = ask;
  });
  const fix = usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Could not load setup.");
      return { auth, chatHostId: ask.chatHostId, client };
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(environmentId, "ask-to-fix"),
      mutationFn: async (build: SandboxSetupBuild, pressed) => {
        const log = await readSetupFixLog(pressed.auth, environmentId, build);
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
  return {
    /** `onTaken` is called once the bot's chat has the message. */
    askToFix: (build: SandboxSetupBuild, onTaken: () => void) =>
      fix.mutate(build, {
        onSuccess: (log) => {
          if (latestAsk.current.send(fixPrompt, log)) onTaken();
        },
      }),
    isPending: fix.isPending,
    isError: fix.isError,
  };
}
