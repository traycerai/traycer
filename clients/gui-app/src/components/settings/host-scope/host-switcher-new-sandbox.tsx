import { useState, type ReactNode } from "react";
import { Check, Plus, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { HOST_SWITCHER_LIST_ATTRIBUTE } from "./host-switcher-portal";
import { configurationLabel } from "@/lib/sandboxes/sandbox-strings";
import type { HostSwitcherComposerMode } from "./host-switcher";
import {
  captureAccountWriteLifetime,
  accountWriteLifetimeCurrent,
} from "@/lib/persist/preference-storage";

/** Changing the configuration previews its defaults. Only the New button stages it. */
export function HostSwitcherNewSandbox(props: {
  readonly composer: HostSwitcherComposerMode;
  readonly disabled: boolean;
  readonly onDismiss: () => void;
}): ReactNode {
  const { composer } = props;
  const [lifetime] = useState(captureAccountWriteLifetime);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const key =
    previewKey ??
    composer.stagedConfigurationKey ??
    composer.rememberedConfigurationKey;
  const row =
    composer.newRows.find((candidate) => candidate.configurationKey === key) ??
    composer.newRows.at(0);
  if (row === undefined) return null;
  const picked = row.configurationKey === composer.stagedConfigurationKey;
  // If a previewed configuration or its price changes mid-gesture, the
  // replacement button must receive a fresh press.
  const offerKey = JSON.stringify([
    row.configurationKey,
    row.label,
    row.subLine,
    row.disabled,
    composer.pickMode,
  ]);
  return (
    <div
      className="flex min-w-0 flex-col gap-1"
      data-testid="host-switcher-new-sandbox"
    >
      {composer.newRows.length > 1 ? (
        <Select
          value={row.configurationKey}
          onValueChange={setPreviewKey}
          disabled={props.disabled}
        >
          <SelectTrigger size="xs" aria-label="Sandbox configuration">
            <SelectValue />
          </SelectTrigger>
          <SelectContent {...{ [HOST_SWITCHER_LIST_ATTRIBUTE]: "true" }}>
            {composer.newRows.map((candidate) => (
              <SelectItem
                key={candidate.configurationKey}
                value={candidate.configurationKey}
              >
                {configurationLabel(candidate.configuration)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <div className="flex min-w-0 items-center gap-1">
        <button
          key={offerKey}
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-start hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          disabled={props.disabled || row.disabled}
          data-testid={`host-switcher-new-sandbox-${row.configurationKey}`}
          data-checked={picked || undefined}
          aria-current={picked || undefined}
          onClick={(event) => {
            // A touch press may leave focus outside the popover. A nested
            // catalogue recovery sheet needs a live return target here.
            event.currentTarget.focus({ preventScroll: true });
            if (
              accountWriteLifetimeCurrent(lifetime) &&
              composer.onPickNew(row.configurationKey) !== false
            )
              props.onDismiss();
          }}
        >
          <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-ui-sm wrap-break-word">{row.label}</span>
            <span className="text-ui-xs text-muted-foreground wrap-break-word">
              {row.subLine}
            </span>
          </span>
          {picked ? <Check className="size-4 shrink-0" aria-hidden /> : null}
        </button>
        <Button
          key={`shape-${offerKey}`}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Shape of ${row.label}`}
          data-testid={`host-switcher-new-sandbox-gear-${row.configurationKey}`}
          disabled={props.disabled || row.disabled || composer.stagedBusy}
          onClick={() => {
            if (!accountWriteLifetimeCurrent(lifetime)) return;
            props.onDismiss();
            composer.onOpenShape(row.configurationKey);
          }}
        >
          <Settings aria-hidden />
        </Button>
      </div>
    </div>
  );
}
