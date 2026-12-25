import type { KeyboardEvent, ReactNode } from "react";
import { SecretsFormSubmit } from "@/components/settings/secrets/secrets-list-layout";
import { pendingFocusProps } from "@/components/settings/secrets/use-secrets-focus-keeper";
import { Button } from "@/components/ui/button";
import type { SecretUsedByLine } from "@/lib/sandboxes/secrets-page-copy";

interface SecretInlineDeletePanelProps {
  readonly secretName: string;
  readonly impactLine: string;
  /** What Remove doesn't reach on computers: `secretRemoveComputersLines`. */
  readonly computersLines: readonly string[];
  /** The connectors that use the key, around a link to Connectors. */
  readonly usedBy: SecretUsedByLine | null;
  readonly onOpenConnectors: () => void;
  readonly blockedReason: string | null;
  readonly errorText: string | null;
  /** The answer was final for this panel: it only closes. */
  readonly finished: boolean;
  readonly isPending: boolean;
  /** The viewer can no longer change the list: Remove and Connectors do nothing. */
  readonly locked: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/**
 * Remove, inside the key's own row: what it costs on the left, Cancel and
 * Remove bottom right, or Close alone once the answer was final. Its menu
 * entry hands focus to Cancel; Escape discards.
 */
export function SecretInlineDeletePanel(
  props: SecretInlineDeletePanelProps,
): ReactNode {
  // Bound to each focusable control, not the panel: the panel is not
  // interactive, and Escape can only come from one of these controls.
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape" && !props.isPending) {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    }
  };

  return (
    <section
      role="group"
      aria-label={`Remove ${props.secretName}`}
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-0.5 outline-none"
      {...pendingFocusProps(props.isPending)}
      data-testid="secret-inline-delete-panel"
    >
      <div className="flex min-w-0 flex-1 basis-1/2 flex-col gap-1 text-ui-sm">
        <p className="text-foreground" data-testid="secret-remove-impact">
          {props.impactLine}
        </p>
        {props.computersLines.map((line) => (
          <p
            key={line}
            className="max-w-[72ch] text-ui-xs wrap-anywhere text-muted-foreground"
            data-testid="secret-remove-computers"
          >
            {line}
          </p>
        ))}
        {props.finished || props.usedBy === null ? null : (
          <p
            className="text-ui-xs text-muted-foreground"
            data-testid="secret-remove-used-by"
          >
            {props.usedBy.before}
            <Button
              type="button"
              variant="link"
              size="inline-xs"
              disabled={props.isPending || props.locked}
              onClick={props.onOpenConnectors}
              onKeyDown={handleKeyDown}
            >
              {props.usedBy.link}
            </Button>
            {props.usedBy.after}
          </p>
        )}
        {props.finished || props.blockedReason === null ? null : (
          <p className="text-ui-xs text-muted-foreground">
            {props.blockedReason}
          </p>
        )}
        {props.errorText === null ? null : (
          <p
            role="alert"
            className="text-ui-xs text-warning-foreground"
            data-testid="secret-remove-error"
          >
            {props.errorText}
          </p>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button
          data-row-panel-focus=""
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.isPending}
          onClick={props.onCancel}
          onKeyDown={handleKeyDown}
          data-testid="secret-remove-cancel"
        >
          {props.finished ? "Close" : "Cancel"}
        </Button>
        {props.finished ? null : (
          <SecretsFormSubmit
            type="button"
            variant="destructive"
            pending={props.isPending}
            ready={!props.locked && props.blockedReason === null}
            onClick={props.onConfirm}
            onKeyDown={handleKeyDown}
            testId="secret-remove-confirm"
          >
            Remove
          </SecretsFormSubmit>
        )}
      </div>
    </section>
  );
}
