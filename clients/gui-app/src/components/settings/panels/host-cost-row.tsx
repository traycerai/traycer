/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview ▸ Cost).
 * Update that file whenever this settings surface changes.
 */
import { useId, useState, type ReactNode } from "react";
import { ChevronRight, Coins } from "lucide-react";
import {
  SandboxCostsPanel,
  SandboxCostSummary,
} from "@/components/hosts/sandbox-card";
import { sandboxHasCost } from "@/components/hosts/sandbox-card-model";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

/** What the sandbox costs now and today; the row opens the ledger under it. */
export function HostCostRow(props: {
  readonly sandbox: HostScopeSandbox;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const compact = useSettingsDensity() === "compact";
  if (!sandboxHasCost(props.sandbox)) return null;
  return (
    <div data-testid="host-overview-cost">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex w-full min-w-0 items-center gap-3 text-left text-ui-sm hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          compact ? "px-4 py-2.5" : "px-5 py-3.5",
        )}
      >
        <Coins aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4">
          <span className="font-medium">
            {HOST_OVERVIEW.definitions.costRow.label}
          </span>
          <span className="min-w-0 wrap-anywhere text-muted-foreground">
            <SandboxCostSummary sandbox={props.sandbox} />
          </span>
        </span>
        <ChevronRight
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
      </button>
      {open ? (
        <div
          id={panelId}
          className={cn(
            "border-t border-border/40",
            compact ? "px-4 py-2.5" : "px-5 py-4",
          )}
        >
          <SandboxCostsPanel sandbox={props.sandbox} />
        </div>
      ) : null}
    </div>
  );
}
