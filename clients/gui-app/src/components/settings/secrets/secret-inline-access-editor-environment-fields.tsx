import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-environment-secret-access";
import type {
  DomainPatternRow,
  DomainPatternRowsDraft,
} from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import {
  MAX_SECRET_DOMAIN_PATTERNS,
  type SecretDomainPatternValidation,
} from "@/lib/sandboxes/secret-domain-patterns";
import { environmentNetworkPolicyAllowListNote } from "@/lib/sandboxes/secrets-page-copy";
import { cn } from "@/lib/utils";

function AllowedDomainsBody(props: {
  readonly environmentLabel: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
}): ReactNode {
  if (props.networkPolicy === null) {
    return (
      <p data-testid="secret-allowed-domains-unavailable">
        This environment&apos;s network policy is unavailable right now.
      </p>
    );
  }
  return (
    <>
      <p className="font-semibold text-foreground">
        {props.environmentLabel} · Network policy
      </p>
      <p className="pt-1">
        These are the domains this environment can reach. A limit on a key can
        only narrow this list.
      </p>
      <p className="pt-1">
        {environmentNetworkPolicyAllowListNote(props.networkPolicy.mode)}
      </p>
      {props.networkPolicy.allow.length === 0 ? (
        <p className="pt-1">
          {props.environmentLabel} has no published permitted destinations to
          show.
        </p>
      ) : (
        <ul className="mt-2 flex max-h-40 flex-col gap-0.5 overflow-y-auto font-mono text-foreground">
          {props.networkPolicy.allow.map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/** "View allowed domains": the environment's network policy, which a limit only narrows. */
export function AllowedDomainsDisclosure(props: {
  readonly environmentLabel: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly disabled: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="secret-view-allowed-domains">
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        aria-expanded={open}
        disabled={props.disabled}
        onClick={() => setOpen((prior) => !prior)}
      >
        View allowed domains
      </Button>
      {open ? (
        <div
          className="mt-2 rounded-md bg-foreground/6 px-2.5 py-2 text-ui-xs text-muted-foreground"
          data-testid="secret-allowed-domains-body"
        >
          <AllowedDomainsBody
            environmentLabel={props.environmentLabel}
            networkPolicy={props.networkPolicy}
          />
        </div>
      ) : null}
    </div>
  );
}

function DomainPatternRowItem(props: {
  readonly row: DomainPatternRow;
  readonly validation: SecretDomainPatternValidation;
  readonly baseId: string;
  readonly disabled: boolean;
  readonly shouldFocus: boolean;
  readonly onChangeValue: (id: number, value: string) => void;
  readonly onToggleSubdomains: (id: number, checked: boolean) => void;
  readonly onRemove: (id: number) => void;
}): ReactNode {
  const { row, validation } = props;
  const inputId = `${props.baseId}-pattern-${row.id}`;
  const checkboxId = `${props.baseId}-subdomains-${row.id}`;
  const previewId = `${props.baseId}-coverage-${row.id}`;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isInvalid = validation.kind === "invalid";

  useEffect(() => {
    if (props.shouldFocus) inputRef.current?.focus({ preventScroll: true });
  }, [props.shouldFocus]);

  return (
    <div
      className="flex flex-col gap-1 border-b border-border/40 pb-2.5 last:border-b-0 last:pb-0"
      data-testid="secret-access-pattern-row"
    >
      <Label htmlFor={inputId} size="xs">
        Domain pattern
      </Label>
      <div className="flex items-center gap-1.5">
        <Input
          id={inputId}
          ref={inputRef}
          font="mono"
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="e.g. api.example.com"
          value={row.value}
          disabled={props.disabled}
          aria-invalid={isInvalid ? true : undefined}
          aria-describedby={previewId}
          onChange={(event) =>
            props.onChangeValue(row.id, event.currentTarget.value)
          }
          data-testid="secret-access-pattern-input"
        />
        <Button
          type="button"
          variant="muted-destructive"
          size="icon-sm-touch"
          disabled={props.disabled}
          aria-label="Remove pattern"
          onClick={() => props.onRemove(row.id)}
          data-testid="secret-access-pattern-remove"
        >
          <Trash2 className="size-4" aria-hidden />
        </Button>
      </div>
      <div className="flex items-center gap-2 pt-1">
        <Checkbox
          id={checkboxId}
          checked={validation.includeSubdomains}
          disabled={props.disabled || !validation.canToggleSubdomains}
          aria-describedby={previewId}
          onCheckedChange={(checked) =>
            props.onToggleSubdomains(row.id, checked === true)
          }
          data-testid="secret-access-include-subdomains"
        />
        <Label htmlFor={checkboxId} variant="option" size="xs">
          Include subdomains
        </Label>
      </div>
      <p
        id={previewId}
        aria-live="polite"
        className={cn(
          "min-h-4 text-ui-xs",
          isInvalid ? "text-destructive" : "text-muted-foreground",
        )}
        data-testid="secret-access-pattern-preview"
      >
        {validation.previewText}
      </p>
    </div>
  );
}

/** The drafted pattern rows and Add pattern, with `trailing` beside it. */
export function DomainPatternFields(props: {
  readonly draft: DomainPatternRowsDraft;
  readonly disabled: boolean;
  readonly trailing: ReactNode;
}): ReactNode {
  const baseId = useId();
  const { draft } = props;
  return (
    <div className="flex flex-col gap-2.5">
      {draft.rows.map((row, index) => (
        <DomainPatternRowItem
          key={row.id}
          row={row}
          validation={draft.evaluated.rows[index]}
          baseId={baseId}
          disabled={props.disabled}
          shouldFocus={draft.focusRowId === row.id}
          onChangeValue={draft.change}
          onToggleSubdomains={draft.toggleSubdomains}
          onRemove={draft.remove}
        />
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {draft.rows.length < MAX_SECRET_DOMAIN_PATTERNS ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.disabled}
            onClick={draft.add}
            data-testid="secret-access-add-pattern"
          >
            <Plus className="size-3.5" aria-hidden />
            Add pattern
          </Button>
        ) : null}
        {props.trailing}
      </div>
    </div>
  );
}
