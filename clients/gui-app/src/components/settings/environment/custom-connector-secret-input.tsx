import { useState, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import type { FormControl } from "./use-custom-connector-form";

/** A key or a header's value, hidden until its eye is pressed. */
export function ConnectorSecretInput(props: {
  readonly id: string | undefined;
  /** Its name where no label points at it. */
  readonly label: string | undefined;
  /** The name of the eye beside it. */
  readonly eye: string;
  readonly control: FormControl;
  readonly variant: "default" | "cell";
  readonly value: string;
  /** The line that says what is wrong with it, or null. */
  readonly problemId: string | null;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const [shown, setShown] = useState(false);
  return (
    <InputGroup variant={props.variant}>
      <InputGroupInput
        id={props.id}
        aria-label={props.label}
        data-control={props.control}
        size="default"
        type={shown ? "text" : "password"}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={props.value}
        aria-invalid={props.problemId === null ? undefined : true}
        aria-describedby={props.problemId ?? undefined}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
      {/* Taller than the field, its padding would push the text off centre. */}
      <InputGroupAddon align="inline-end" className="-my-1.5">
        <InputGroupButton
          size="icon-xs"
          aria-label={props.eye}
          aria-pressed={shown}
          onClick={() => setShown(!shown)}
        >
          {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
