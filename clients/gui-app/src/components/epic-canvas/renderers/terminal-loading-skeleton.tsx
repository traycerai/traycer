import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";

/**
 * Shared loading state for terminal tiles: the xterm Suspense fallback and the
 * host-reachability check both render this, so opening a terminal reads as one
 * continuous skeleton into the live xterm.
 */
export function TerminalLoadingSkeleton() {
  return (
    <div className="flex h-full w-full items-center justify-center gap-2 bg-canvas text-ui-sm text-muted-foreground">
      <span>Starting terminal</span>
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
    </div>
  );
}
