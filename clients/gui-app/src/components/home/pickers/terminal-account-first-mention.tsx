import { useEffect, type ReactNode } from "react";
import { useComposerStagedSandboxName } from "@/components/composer/composer-staged-surface-key";
import { terminalAccountSentence } from "@/components/settings/host-scope/host-access-model";
import { findHostOption } from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useTerminalAccountMentionStore } from "@/stores/onboarding/terminal-account-mention-store";

/**
 * Explains the local sign-in on the first picker that names it, using the
 * staged sandbox or remote computer's name when available.
 */
export function TerminalAccountFirstMention(props: {
  /** Whether the picker names a Terminal account for the active provider. */
  readonly named: boolean;
  /** The host the next run executes on; `null` for the app-wide default. */
  readonly runTargetHostId: string | null;
}): ReactNode {
  const host = findHostOption(useHostOptions().hosts, props.runTargetHostId);
  const stagedName = useComposerStagedSandboxName();
  const explained = useTerminalAccountMentionStore((state) => state.explained);
  const markExplained = useTerminalAccountMentionStore(
    (state) => state.markExplained,
  );
  const shown = props.named && !explained;
  // Counted as said once the picker that said it goes away, so it does not
  // vanish under the person while they read it.
  useEffect(() => {
    if (!shown) return undefined;
    return () => {
      markExplained();
    };
  }, [shown, markExplained]);
  if (!shown) return null;
  return (
    <p
      className="px-2 pt-1.5 text-ui-xs text-muted-foreground"
      data-testid="terminal-account-first-mention"
    >
      {terminalAccountSentence(
        stagedName ?? (host === null || host.isLocalMachine ? null : host.name),
      )}
    </p>
  );
}
