import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-environment-secret-access";
import {
  AllowedDomainsDisclosure,
  DomainPatternFields,
} from "@/components/settings/secrets/secret-inline-access-editor-environment-fields";
import { useDomainPatternRows } from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import { sameSecretDomainPatternSet } from "@/lib/sandboxes/secret-domain-patterns";

/** A key with no limit opens with one empty row to type into. */
function draftValuesOf(savedPatterns: readonly string[]): readonly string[] {
  return savedPatterns.length === 0 ? [""] : savedPatterns;
}

/** Domain limits for one environment key: the same limits for every sandbox. */
export function SecretInlineAccessEditor(props: {
  readonly secretName: string;
  readonly configurationName: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly savedPatterns: readonly string[];
  readonly isLoadingAccess: boolean;
  readonly isSaving: boolean;
  readonly errorText: string | null;
  readonly onSave: (destinationPatterns: readonly string[]) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const headingId = `${useId()}-heading`;
  const patterns = useDomainPatternRows(draftValuesOf(props.savedPatterns));

  // The access read's answer on open, or after a conflict, redrafts.
  const savedSignature = JSON.stringify(props.savedPatterns);
  const [draftedFrom, setDraftedFrom] = useState(savedSignature);
  if (draftedFrom !== savedSignature) {
    setDraftedFrom(savedSignature);
    patterns.reset(draftValuesOf(props.savedPatterns));
  }

  const formRef = useRef<HTMLFormElement | null>(null);
  const onFormEscape = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== "Escape" || props.isSaving) return;
    event.preventDefault();
    event.stopPropagation();
    props.onCancel();
  });
  useEffect(() => {
    const form = formRef.current;
    if (form === null) return;
    form.addEventListener("keydown", onFormEscape);
    return () => form.removeEventListener("keydown", onFormEscape);
  }, []);

  const disabled = props.isSaving || props.isLoadingAccess;
  const drafted = patterns.evaluated.canonicalPatterns;
  const canSave =
    !disabled &&
    !patterns.incomplete &&
    !sameSecretDomainPatternSet(props.savedPatterns, drafted);

  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (canSave) props.onSave(drafted);
  };

  return (
    <section aria-labelledby={headingId} className="pb-1">
      <form
        autoComplete="off"
        noValidate
        ref={formRef}
        onSubmit={submit}
        className="flex flex-col gap-3"
        data-testid="secret-access-editor"
      >
        <h3
          id={headingId}
          className="text-ui-sm font-semibold text-foreground wrap-anywhere"
        >
          Domain limits for{" "}
          <code className="font-mono text-code-sm">{props.secretName}</code>
        </h3>
        {patterns.rows.length > 0 ? (
          <p
            className="text-ui-xs text-muted-foreground"
            data-testid="secret-access-restriction-hint"
          >
            These limits apply to every sandbox in {props.configurationName}.
          </p>
        ) : null}
        <AllowedDomainsDisclosure
          environmentLabel={props.configurationName}
          networkPolicy={props.networkPolicy}
          disabled={props.isLoadingAccess}
        />
        {patterns.rows.length === 0 ? (
          <p
            className="text-ui-xs text-muted-foreground"
            data-testid="secret-access-empty-patterns"
          >
            Saving with no patterns lets any domain {props.configurationName}{" "}
            allows receive this key.
          </p>
        ) : null}
        <DomainPatternFields
          draft={patterns}
          disabled={disabled}
          trailing={null}
        />
        {props.errorText === null ? null : (
          <p
            role="alert"
            className="text-ui-xs text-destructive"
            data-testid="secret-access-error"
          >
            {props.errorText}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.isSaving}
            onClick={props.onCancel}
            data-testid="secret-access-cancel"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="default"
            size="sm"
            disabled={!canSave}
            data-testid="secret-access-save"
          >
            Save changes
            {props.isSaving ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
                tone="muted"
              />
            ) : null}
          </Button>
        </div>
      </form>
    </section>
  );
}
