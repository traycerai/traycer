import type { ReactNode, RefObject } from "react";
import { Eye, EyeOff } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import type { SecretValueDraft } from "@/components/settings/secrets/use-secret-value-draft";

/** "Value" with its show-value eye. The value never leaves `draft`. */
export function SecretValueField({
  ref,
  ...props
}: {
  /** Where the form moves focus to the value itself. */
  readonly ref: RefObject<HTMLInputElement | null> | undefined;
  readonly id: string;
  readonly placeholder?: string;
  readonly className: string;
  readonly draft: SecretValueDraft;
  readonly disabled: boolean;
  readonly invalid: boolean;
  /** The problem line that explains an invalid value, if it has an id. */
  readonly describedBy: string | undefined;
  /** The control its panel hands focus to. */
  readonly panelFocus: boolean;
  readonly onChange: (next: string) => void;
}): ReactNode {
  const { draft } = props;
  return (
    <div className={props.className}>
      <Label htmlFor={props.id}>Value</Label>
      <InputGroup>
        <InputGroupInput
          id={props.id}
          ref={ref}
          data-row-panel-focus={props.panelFocus ? "" : undefined}
          size="default"
          type={draft.revealed ? "text" : "password"}
          autoComplete="new-password"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={props.placeholder ?? "Paste an API key or token"}
          value={draft.value}
          disabled={props.disabled}
          aria-invalid={props.invalid ? true : undefined}
          aria-describedby={props.invalid ? props.describedBy : undefined}
          onChange={(event) => props.onChange(event.currentTarget.value)}
          data-testid="secret-editor-value"
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            disabled={props.disabled}
            aria-label={draft.revealed ? "Hide value" : "Show value"}
            aria-pressed={draft.revealed}
            onClick={() => draft.setRevealed(!draft.revealed)}
            data-testid="secret-editor-reveal"
          >
            {draft.revealed ? (
              <EyeOff className="size-4" aria-hidden />
            ) : (
              <Eye className="size-4" aria-hidden />
            )}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
