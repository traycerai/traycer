import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { Eye, EyeOff } from "lucide-react";
import { SecretsFormSubmit } from "@/components/settings/secrets/secrets-list-layout";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import type { SecretEditorProblem } from "@/components/settings/secrets/secret-inline-editor";
/**
 * Replace value inside a key's own row: one Value field with its show-value
 * eye, Cancel and Save. The typed value lives in this form only and leaves it
 * in `onReplace`; Escape cancels. Locked, only Cancel works.
 */
export function SecretRowReplaceForm(props: {
  readonly secretName: string;
  /** The version Replace compares against; null while it is not known. */
  readonly expectedVersionId: string | null;
  readonly isPending: boolean;
  /** The viewer can no longer change the list. */
  readonly locked: boolean;
  readonly problem: SecretEditorProblem | null;
  readonly onClearProblem: () => void;
  readonly onReplace: (value: string, expectedVersionId: string) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const inputId = `${useId()}-value`;
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const valueRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    valueRef.current?.focus({ preventScroll: true });
    const clearOnHide = (): void => {
      setValue("");
      setRevealed(false);
    };
    window.addEventListener("pagehide", clearOnHide);
    return () => window.removeEventListener("pagehide", clearOnHide);
  }, []);

  const onFormEscape = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== "Escape" || props.isPending) return;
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

  const { expectedVersionId } = props;
  // Locked through every write on the row, this one included.
  const inert = props.locked;
  const canSave = !inert && value.length > 0 && expectedVersionId !== null;
  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (canSave) props.onReplace(value, expectedVersionId);
  };

  return (
    <form
      ref={formRef}
      autoComplete="off"
      noValidate
      aria-label={`Replace value of ${props.secretName}`}
      onSubmit={submit}
      className="flex flex-wrap items-end justify-between gap-3 pt-0.5"
      data-testid="secret-row-replace-form"
    >
      <div className="flex min-w-0 flex-1 basis-1/2 flex-col gap-1.5 sm:max-w-120">
        <Label htmlFor={inputId}>Value</Label>
        <InputGroup>
          <InputGroupInput
            id={inputId}
            ref={valueRef}
            data-row-panel-focus={props.locked ? undefined : ""}
            size="default"
            type={revealed ? "text" : "password"}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Paste an API key or token"
            value={value}
            disabled={inert}
            aria-invalid={props.problem === null ? undefined : true}
            onChange={(event) => {
              if (props.problem !== null) props.onClearProblem();
              setValue(event.currentTarget.value);
            }}
            data-testid="secret-editor-value"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              disabled={inert}
              aria-label={revealed ? "Hide value" : "Show value"}
              aria-pressed={revealed}
              onClick={() => setRevealed((prior) => !prior)}
              data-testid="secret-editor-reveal"
            >
              {revealed ? (
                <EyeOff className="size-4" aria-hidden />
              ) : (
                <Eye className="size-4" aria-hidden />
              )}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.isPending}
          onClick={props.onCancel}
          data-row-panel-focus={props.locked ? "" : undefined}
          data-testid="secret-editor-cancel"
        >
          Cancel
        </Button>
        <SecretsFormSubmit
          type="submit"
          variant="default"
          pending={props.isPending}
          ready={canSave}
          onClick={undefined}
          onKeyDown={undefined}
          testId="secret-editor-submit"
        >
          Save
        </SecretsFormSubmit>
      </div>
      {props.problem === null ? null : (
        <p
          role="alert"
          className="basis-full text-ui-xs text-destructive"
          data-testid="secret-editor-problem"
        >
          {props.problem.message}
        </p>
      )}
    </form>
  );
}
