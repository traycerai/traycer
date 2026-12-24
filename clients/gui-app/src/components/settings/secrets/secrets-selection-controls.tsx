import { useState, type ReactNode } from "react";
import { Trash2, X } from "lucide-react";
import type { SecretsRemoval } from "@/components/settings/secrets/use-secrets-remove";
import type { SecretsSelection } from "@/components/settings/secrets/use-secrets-selection";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useSecretMcpServerNames } from "@/hooks/environment/team/use-mcp-servers";
import {
  secretsRemoveConnectorsLine,
  secretsRemoveImpactLine,
  secretsRemoveLabel,
  secretsRemoveTitle,
} from "@/lib/sandboxes/secrets-page-copy";
import { navigateToSettingsSection } from "@/lib/settings-navigation";

/**
 * Over the selected secrets. It comes after the list and sticks to the bottom
 * of the page's scroller, so no row moves for it, and at the end of the page
 * it rests under the last row.
 */
function SecretsSelectionBar(props: {
  readonly count: number;
  /** A Remove is in flight: the button keeps its focus but opens nothing. */
  readonly waiting: boolean;
  readonly onClear: () => void;
  readonly onRemove: (button: HTMLElement) => void;
}): ReactNode {
  return (
    <div
      className="sticky bottom-safe-bottom-gutter z-10 flex flex-wrap items-center gap-3 rounded-lg border border-border/80 bg-popover px-5 py-3 shadow-2xl ring-1 ring-foreground/10"
      data-selection-controls=""
      data-testid="secrets-selection-bar"
    >
      <span className="text-ui-sm font-medium text-foreground">
        {props.count} selected
      </span>
      <div className="ml-auto flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={props.onClear}
          data-testid="secrets-selection-clear"
        >
          <X className="size-4" aria-hidden />
          Clear
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          aria-disabled={props.waiting || undefined}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          onClick={(event) => props.onRemove(event.currentTarget)}
          data-testid="secrets-selection-remove"
        >
          <Trash2 className="size-4" aria-hidden />
          {secretsRemoveLabel(props.count)}
        </Button>
      </div>
    </div>
  );
}

const MODES = ["environment", "fixed"] as const;

function RemovedNames(props: {
  readonly secrets: SecretsRemoval["secrets"];
}): ReactNode {
  return (
    <ul className="max-h-[min(30vh,12rem)] overflow-y-auto font-mono text-ui-xs text-foreground">
      {props.secrets.map(({ secretId, name }) => (
        <li key={secretId} className="py-0.5 wrap-anywhere">
          {name}
        </li>
      ))}
    </ul>
  );
}

/**
 * The one confirmation for the selected secrets: what losing them costs, by
 * type, over the names it applies to, and the connectors that use any of
 * them. It names and removes what was selected as it opened.
 */
function SecretsRemoveDialog(props: {
  readonly removal: SecretsRemoval;
  readonly configurationName: string;
  readonly opener: HTMLElement | null;
  /** Focus has nowhere to return to: the bar went with its secrets. */
  readonly onOpenerGone: () => void;
  readonly onOpenConnectors: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const { opener } = props;
  const { environmentId, secrets } = props.removal;
  const servers = useSecretMcpServerNames(
    { environmentId, resolved: true },
    secrets.map(({ secretId }) => secretId),
    true,
  );
  const usedBy = secretsRemoveConnectorsLine(servers, secrets.length);
  const costs = MODES.map((mode) => {
    const lost = secrets.filter((secret) => secret.mode === mode);
    return {
      mode,
      lost,
      line: secretsRemoveImpactLine(props.configurationName, mode, lost.length),
    };
  }).filter(({ lost }) => lost.length > 0);
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
      title={secretsRemoveTitle(secrets.map(({ name }) => name))}
      description={costs.at(0)?.line ?? null}
      cascadeSummary={null}
      actionLabel={secretsRemoveLabel(secrets.length)}
      isPending={false}
      blockedReason={null}
      returnFocusTo={opener}
      onCloseAutoFocus={(event) => {
        if (opener?.isConnected === true) return;
        event.preventDefault();
        props.onOpenerGone();
      }}
      onConfirm={props.onConfirm}
    >
      {secrets.length === 1 && usedBy === null ? null : (
        <div className="flex flex-col gap-2 px-5 pb-5">
          {costs.map(({ mode, lost, line }, index) => (
            <div key={mode} className="flex flex-col gap-2">
              {index === 0 ? null : (
                <p className="text-ui-sm text-muted-foreground">{line}</p>
              )}
              {/* The title names one secret alone. */}
              {secrets.length === 1 ? null : <RemovedNames secrets={lost} />}
            </div>
          ))}
          {usedBy === null ? null : (
            <p
              className="text-ui-xs text-muted-foreground"
              data-testid="secrets-remove-used-by"
            >
              {usedBy.before}
              <Button
                type="button"
                variant="link"
                size="inline-xs"
                onClick={props.onOpenConnectors}
              >
                {usedBy.link}
              </Button>
              {usedBy.after}
            </p>
          )}
        </div>
      )}
    </ConfirmDestructiveDialog>
  );
}

/** The bar while secrets are selected, and the confirmation it opens. */
export function SecretsSelectionActions(props: {
  readonly selection: SecretsSelection;
  readonly configurationName: string;
  /** Moves focus off a bar that went while the confirmation held it. */
  readonly onSelectionGone: () => void;
}): ReactNode {
  const { selection } = props;
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  return (
    <>
      {selection.selectedCount === 0 ? null : (
        <SecretsSelectionBar
          count={selection.selectedCount}
          waiting={selection.removing.size > 0}
          onClear={selection.clear}
          onRemove={(button) => {
            setOpener(button);
            selection.ask();
          }}
        />
      )}
      {selection.confirming === null ? null : (
        <SecretsRemoveDialog
          removal={selection.confirming}
          configurationName={props.configurationName}
          opener={opener}
          onOpenerGone={props.onSelectionGone}
          onOpenConnectors={() => {
            selection.cancel();
            navigateToSettingsSection("mcp-servers");
          }}
          onCancel={selection.cancel}
          onConfirm={selection.confirm}
        />
      )}
    </>
  );
}
