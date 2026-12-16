import { useEffect, useId, useRef, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type {
  DomainPatternRow,
  DomainPatternRowsDraft,
} from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import {
  MAX_SECRET_DOMAIN_PATTERNS,
  type SecretDomainPatternValidation,
} from "@/lib/sandboxes/secret-domain-patterns";

function DomainPatternRowItem(props: {
  readonly row: DomainPatternRow;
  readonly index: number;
  readonly validation: SecretDomainPatternValidation;
  readonly baseId: string;
  readonly disabled: boolean;
  readonly shouldFocus: boolean;
  readonly panelFocus: boolean;
  readonly onChangeValue: (id: number, value: string) => void;
  readonly onToggleSubdomains: (id: number, checked: boolean) => void;
  readonly onRemove: (id: number) => void;
}): ReactNode {
  const { row, validation } = props;
  const checkboxId = `${props.baseId}-subdomains-${row.id}`;
  const problemId = `${props.baseId}-problem-${row.id}`;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const problem = validation.kind === "invalid" ? validation.message : null;

  useEffect(() => {
    if (props.shouldFocus) inputRef.current?.focus({ preventScroll: true });
  }, [props.shouldFocus]);

  return (
    <div
      className="grid max-w-160 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
      data-testid="secret-access-pattern-row"
    >
      <Input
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
        aria-label={`Domain pattern ${props.index + 1}`}
        aria-invalid={problem === null ? undefined : true}
        aria-describedby={problem === null ? undefined : problemId}
        onChange={(event) =>
          props.onChangeValue(row.id, event.currentTarget.value)
        }
        data-row-panel-focus={props.panelFocus ? "" : undefined}
        data-testid="secret-access-pattern-input"
      />
      <div className="col-span-full row-start-2 flex items-center gap-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
        <Checkbox
          id={checkboxId}
          checked={validation.includeSubdomains}
          disabled={props.disabled || !validation.canToggleSubdomains}
          onCheckedChange={(checked) =>
            props.onToggleSubdomains(row.id, checked === true)
          }
          data-testid="secret-access-include-subdomains"
        />
        <Label htmlFor={checkboxId} variant="option" size="xs">
          Include subdomains
        </Label>
      </div>
      <Button
        type="button"
        variant="muted"
        size="icon-sm-touch"
        className="col-start-2 row-start-1 sm:col-start-3"
        disabled={props.disabled}
        aria-label={`Remove pattern ${props.index + 1}`}
        onClick={() => props.onRemove(row.id)}
        data-testid="secret-access-pattern-remove"
      >
        <X className="size-3.5" aria-hidden />
      </Button>
      {problem === null ? null : (
        <p
          id={problemId}
          role="alert"
          className="col-span-full text-ui-xs text-destructive"
          data-testid="secret-access-pattern-problem"
        >
          {problem}
        </p>
      )}
    </div>
  );
}

export function DomainPatternFields(props: {
  readonly draft: DomainPatternRowsDraft;
  readonly disabled: boolean;
  /** The first row's field is its panel's first focus target. */
  readonly markFirstForFocus: boolean;
}): ReactNode {
  const baseId = useId();
  const { draft } = props;
  if (draft.rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {draft.rows.map((row, index) => (
        <DomainPatternRowItem
          key={row.id}
          row={row}
          index={index}
          validation={draft.evaluated.rows[index]}
          baseId={baseId}
          disabled={props.disabled}
          shouldFocus={draft.focusRowId === row.id}
          panelFocus={index === 0 ? props.markFirstForFocus : false}
          onChangeValue={draft.change}
          onToggleSubdomains={draft.toggleSubdomains}
          onRemove={draft.remove}
        />
      ))}
    </div>
  );
}

export function DomainPatternAddButton(props: {
  readonly draft: DomainPatternRowsDraft;
  readonly disabled: boolean;
}): ReactNode {
  if (props.draft.rows.length >= MAX_SECRET_DOMAIN_PATTERNS) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-ml-2.5"
      disabled={props.disabled}
      onClick={props.draft.add}
      data-testid="secret-access-add-pattern"
    >
      <Plus className="size-3.5" aria-hidden />
      Add pattern
    </Button>
  );
}
