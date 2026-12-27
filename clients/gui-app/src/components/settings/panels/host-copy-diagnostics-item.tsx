import type { ReactNode } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";

/** A computer's facts as text for support; a sandbox has its own, with its ledger. */
export function HostCopyDiagnosticsItem(props: {
  readonly facts: Readonly<Record<string, unknown>>;
}): ReactNode {
  const clipboard = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success("Diagnostics copied"),
    onError: () => toast.error("Couldn't copy the diagnostics."),
  });
  return (
    <DropdownMenuItem
      data-testid="host-overview-copy-diagnostics"
      onSelect={() => clipboard.copy(JSON.stringify(props.facts, null, 2))}
    >
      <Copy className="size-3.5" aria-hidden />
      Copy diagnostics
    </DropdownMenuItem>
  );
}
