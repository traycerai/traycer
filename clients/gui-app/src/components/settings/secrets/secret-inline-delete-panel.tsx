import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

export interface SecretUsedByNotice {
  readonly before: string;
  readonly link: string;
  readonly after: string;
}

export interface SecretInlineDeletePanelProps {
  readonly secretName: string;
  readonly impactLine: string;
  /** Names every sandbox that loses access when the summary is a count. */
  readonly impactHolderLabels: readonly string[] | null;
  readonly usedBy: SecretUsedByNotice | null;
  readonly blockedReason: string | null;
  readonly errorText: string | null;
  readonly isPending: boolean;
  readonly autoFocusCancel: boolean;
  readonly onNavigateConnectors: (() => void) | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/**
 * Compact in-place row confirmation for removing a secret.
 * Initial focus lands on Cancel; Escape discards and restores the row.
 */
export function SecretInlineDeletePanel(
  props: SecretInlineDeletePanelProps,
): ReactNode {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (props.autoFocusCancel) {
      cancelRef.current?.focus({ preventScroll: true });
    }
  }, [props.autoFocusCancel]);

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
      aria-labelledby={titleId}
      className="my-1.5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5"
      data-testid="secret-inline-delete-panel"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3
          id={titleId}
          className="text-ui-sm font-semibold text-foreground wrap-anywhere"
        >
          Remove{" "}
          <code className="font-mono text-code-sm font-medium">
            {props.secretName}
          </code>
          ?
        </h3>
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="secret-remove-impact"
        >
          {props.impactLine}
        </p>
        {props.impactHolderLabels !== null &&
        props.impactHolderLabels.length > 1 ? (
          <details className="text-ui-xs text-muted-foreground">
            <summary className="cursor-pointer" onKeyDown={handleKeyDown}>
              Which sandboxes
            </summary>
            <ul className="mt-1 list-inside list-disc">
              {props.impactHolderLabels.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          </details>
        ) : null}
        {props.usedBy !== null ? (
          <p
            className="text-ui-xs text-muted-foreground"
            data-testid="secret-remove-used-by"
          >
            {props.usedBy.before}
            {props.onNavigateConnectors !== null ? (
              <Button
                type="button"
                variant="link"
                size="inline-xs"
                onClick={props.onNavigateConnectors}
                onKeyDown={handleKeyDown}
              >
                {props.usedBy.link}
              </Button>
            ) : (
              <span>{props.usedBy.link}</span>
            )}
            {props.usedBy.after}
          </p>
        ) : null}
        {props.blockedReason !== null ? (
          <p className="text-ui-xs text-muted-foreground">
            {props.blockedReason}
          </p>
        ) : null}
        {props.errorText !== null ? (
          <p
            role="alert"
            className="text-ui-xs text-warning-foreground"
            data-testid="secret-remove-error"
          >
            {props.errorText}
          </p>
        ) : null}
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button
          ref={cancelRef}
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.isPending}
          onClick={props.onCancel}
          onKeyDown={handleKeyDown}
          data-testid="secret-remove-cancel"
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={props.isPending || props.blockedReason !== null}
          onClick={props.onConfirm}
          onKeyDown={handleKeyDown}
          data-testid="secret-remove-confirm"
        >
          Remove
          {props.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
        </Button>
      </div>
    </section>
  );
}
