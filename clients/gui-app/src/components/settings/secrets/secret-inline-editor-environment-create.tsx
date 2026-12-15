import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-secret-scoped-access";
import {
  MAX_SECRET_DOMAIN_PATTERNS,
  type EvaluatedSecretDomainPatternList,
  type SecretDomainPatternValidation,
} from "@/lib/sandboxes/secret-domain-patterns";
import { environmentNetworkPolicyAllowListNote } from "@/lib/sandboxes/secret-request-environment-reach";
import { environmentDraftReachSummary } from "@/components/settings/secrets/secret-inline-access-editor-environment.model";
import {
  type SecretInlineEditorEnvironmentCreateContext,
  type SecretInlineEnvironmentPatternRow,
} from "@/components/settings/secrets/secret-inline-editor-environment-draft";

export type { SecretInlineEditorEnvironmentCreateContext } from "@/components/settings/secrets/secret-inline-editor-environment-draft";

function EnvironmentPatternRow(props: {
  readonly row: SecretInlineEnvironmentPatternRow;
  readonly validation: SecretDomainPatternValidation;
  readonly baseId: string;
  readonly canRemove: boolean;
  readonly disabled: boolean;
  readonly focusOnMount: boolean;
  readonly onChangeValue: (id: number, value: string) => void;
  readonly onToggleSubdomains: (id: number, checked: boolean) => void;
  readonly onRemove: (id: number) => void;
}): ReactNode {
  const inputId = `${props.baseId}-pattern-${props.row.id}`;
  const checkboxId = `${props.baseId}-subdomains-${props.row.id}`;
  const previewId = `${props.baseId}-coverage-${props.row.id}`;
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (props.focusOnMount) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [props.focusOnMount]);

  const isInvalid = props.validation.kind === "invalid";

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
          value={props.row.value}
          disabled={props.disabled}
          aria-invalid={isInvalid ? true : undefined}
          aria-describedby={previewId}
          onChange={(event) =>
            props.onChangeValue(props.row.id, event.currentTarget.value)
          }
          data-testid="secret-access-pattern-input"
        />
        {props.canRemove ? (
          <Button
            type="button"
            variant="muted-destructive"
            size="icon-sm-touch"
            disabled={props.disabled}
            aria-label="Remove pattern"
            onClick={() => props.onRemove(props.row.id)}
            data-testid="secret-access-pattern-remove"
          >
            <Trash2 className="size-4" aria-hidden />
          </Button>
        ) : null}
      </div>
      <div className="flex items-center gap-2 pt-1">
        <Checkbox
          id={checkboxId}
          checked={props.validation.includeSubdomains}
          disabled={props.disabled || !props.validation.canToggleSubdomains}
          aria-describedby={previewId}
          onCheckedChange={(checked) =>
            props.onToggleSubdomains(props.row.id, checked === true)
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
        className={
          isInvalid
            ? "min-h-4 text-ui-xs text-destructive"
            : "min-h-4 text-ui-xs text-muted-foreground"
        }
        data-testid="secret-access-pattern-preview"
      >
        {props.validation.previewText}
      </p>
    </div>
  );
}

function AllowedDomainsBody(props: {
  readonly environmentLabel: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
}): ReactNode {
  if (props.networkPolicy === null) {
    return (
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-editor-allowed-domains-unavailable"
      >
        This environment&apos;s network policy is unavailable right now.
      </p>
    );
  }
  const policyNote = environmentNetworkPolicyAllowListNote(
    props.networkPolicy.mode,
  );
  if (props.networkPolicy.allow.length === 0) {
    return (
      <div
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-editor-allowed-domains-body"
      >
        <p className="font-semibold text-foreground">
          {props.environmentLabel} · Network policy
        </p>
        <p className="pt-1">
          {props.environmentLabel} has no published permitted destinations to
          show.
        </p>
        <p className="pt-1">{policyNote}</p>
      </div>
    );
  }
  return (
    <div
      className="rounded-md bg-foreground/6 px-2.5 py-2 text-ui-xs text-muted-foreground"
      data-testid="secret-editor-allowed-domains-body"
    >
      <p className="font-semibold text-foreground">
        {props.environmentLabel} · Network policy
      </p>
      <p className="pt-1">
        These are published permitted destinations for this environment. A limit
        on this key only narrows where the key may be used.
      </p>
      <p className="pt-1">{policyNote}</p>
      <ul className="mt-2 flex max-h-40 flex-col gap-0.5 overflow-y-auto font-mono text-foreground">
        {props.networkPolicy.allow.map((entry) => (
          <li key={entry}>{entry}</li>
        ))}
      </ul>
    </div>
  );
}

export function SecretInlineEditorEnvironmentCreateSection(props: {
  readonly environment: SecretInlineEditorEnvironmentCreateContext;
  readonly limitExpanded: boolean;
  readonly limitsEngaged: boolean;
  readonly patternRows: readonly SecretInlineEnvironmentPatternRow[];
  readonly evaluatedPatterns: EvaluatedSecretDomainPatternList;
  readonly focusRowId: number | null;
  readonly disabled: boolean;
  readonly onToggleLimitDomains: () => void;
  readonly onRemoveLimits: () => void;
  readonly onAddPatternRow: () => void;
  readonly onChangePatternValue: (id: number, value: string) => void;
  readonly onTogglePatternSubdomains: (id: number, checked: boolean) => void;
  readonly onRemovePatternRow: (id: number) => void;
}): ReactNode {
  const baseId = useId();
  const [showAllowed, setShowAllowed] = useState(false);
  const draftPatterns = props.limitsEngaged
    ? props.evaluatedPatterns.canonicalPatterns
    : [];

  // With no policy and no limit there is no reach to state; the unavailable
  // notice below says why.
  const audienceReach =
    props.environment.networkPolicy === null && draftPatterns.length === 0
      ? null
      : environmentDraftReachSummary({
          patterns: draftPatterns,
          environmentLabel: props.environment.environmentLabel,
          networkPolicy: props.environment.networkPolicy,
          capabilitiesLoaded: true,
        });

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/40 bg-foreground/3 px-3 py-2.5"
      data-testid="secret-editor-environment-create"
    >
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="secret-editor-audience"
      >
        All current and future sandboxes in {props.environment.environmentLabel}{" "}
        can use this secret.
        {audienceReach === null ? null : ` ${audienceReach}`}
      </p>
      {props.environment.networkPolicy === null ? (
        <AllowedDomainsBody
          environmentLabel={props.environment.environmentLabel}
          networkPolicy={null}
        />
      ) : null}
      <div data-testid="secret-editor-view-allowed-domains">
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          disabled={props.disabled}
          onClick={() => setShowAllowed((open) => !open)}
        >
          View allowed domains
        </Button>
        {showAllowed ? (
          <div className="pt-1">
            <AllowedDomainsBody
              environmentLabel={props.environment.environmentLabel}
              networkPolicy={props.environment.networkPolicy}
            />
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.disabled}
          onClick={props.onToggleLimitDomains}
          data-testid="secret-editor-limit-domains-toggle"
        >
          <ChevronRight
            className={
              props.limitExpanded
                ? "size-3.5 rotate-90 transition-transform"
                : "size-3.5 transition-transform"
            }
            aria-hidden
          />
          Limit domains
        </Button>
        {props.limitsEngaged ? (
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            disabled={props.disabled}
            onClick={props.onRemoveLimits}
            data-testid="secret-editor-remove-limits"
          >
            Remove limits
          </Button>
        ) : null}
      </div>
      {props.limitExpanded ? (
        <div
          className="flex flex-col gap-2 border-t border-border/40 pt-2"
          data-testid="secret-editor-limit-domains-panel"
        >
          {props.patternRows.map((row, index) => {
            const validation = props.evaluatedPatterns.rows[index];
            return (
              <EnvironmentPatternRow
                key={row.id}
                row={row}
                validation={validation}
                baseId={baseId}
                canRemove={props.patternRows.length > 1}
                disabled={props.disabled}
                focusOnMount={props.focusRowId === row.id}
                onChangeValue={props.onChangePatternValue}
                onToggleSubdomains={props.onTogglePatternSubdomains}
                onRemove={props.onRemovePatternRow}
              />
            );
          })}
          {props.patternRows.length < MAX_SECRET_DOMAIN_PATTERNS ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={props.disabled}
              className="w-full sm:w-auto"
              onClick={props.onAddPatternRow}
            >
              <Plus className="size-3.5" aria-hidden />
              Add pattern
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
