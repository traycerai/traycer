import { useId, type ReactNode } from "react";
import type { AntigravityLoginMethod } from "@traycer/protocol/host/provider-schemas";
import {
  ChoiceTile,
  ChoiceTileDescription,
  ChoiceTileTitle,
} from "@/components/ui/choice-tile";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { isAntigravityLoginMethod } from "./antigravity-sign-in-method-model";
import type { ProviderProfileLoginFlowState } from "./use-provider-profile-login-flow";

interface AntigravityMethodOption {
  readonly value: AntigravityLoginMethod;
  readonly title: string;
  readonly description: string;
}

const ANTIGRAVITY_METHOD_OPTIONS: readonly AntigravityMethodOption[] = [
  {
    value: "oauth-personal",
    title: "Google account",
    description: "Sign in with a personal Google account in your browser.",
  },
  {
    value: "oauth-business",
    title: "Gemini Enterprise",
    description:
      "Sign in with a Gemini Enterprise organization account in your browser.",
  },
  {
    value: "agent-platform",
    title: "Google Cloud",
    description:
      "Use Application Default Credentials configured on this computer.",
  },
];

export function AntigravitySignInMethodChooser(props: {
  readonly value: AntigravityLoginMethod;
  readonly disabled: boolean;
  readonly onChange: (method: AntigravityLoginMethod) => void;
}): ReactNode {
  const baseId = useId();
  const headingId = `${baseId}-heading`;

  return (
    <div className="flex flex-col gap-2">
      <div id={headingId} className="text-ui-sm font-medium text-foreground">
        Sign-in method
      </div>
      <RadioGroup
        aria-labelledby={headingId}
        value={props.value}
        disabled={props.disabled}
        onValueChange={(next) => {
          if (isAntigravityLoginMethod(next)) {
            props.onChange(next);
          }
        }}
      >
        {ANTIGRAVITY_METHOD_OPTIONS.map((option) => {
          const titleId = `${baseId}-${option.value}-title`;
          const descriptionId = `${baseId}-${option.value}-desc`;
          return (
            <ChoiceTile
              key={option.value}
              data-testid={`antigravity-signin-method-${option.value}`}
              onClick={() => {
                if (!props.disabled) {
                  props.onChange(option.value);
                }
              }}
            >
              <RadioGroupItem
                value={option.value}
                aria-labelledby={titleId}
                aria-describedby={descriptionId}
                disabled={props.disabled}
              />
              <ChoiceTileTitle id={titleId}>{option.title}</ChoiceTileTitle>
              <ChoiceTileDescription id={descriptionId}>
                {option.description}
              </ChoiceTileDescription>
            </ChoiceTile>
          );
        })}
      </RadioGroup>
    </div>
  );
}

export function AntigravitySignInMethodStepSection(props: {
  readonly supported: boolean;
  readonly flowKind: ProviderProfileLoginFlowState["kind"];
  readonly value: AntigravityLoginMethod;
  readonly disabled: boolean;
  readonly onChange: (method: AntigravityLoginMethod) => void;
}): ReactNode {
  if (
    !props.supported ||
    (props.flowKind !== "start" && props.flowKind !== "failed")
  ) {
    return null;
  }
  return (
    <AntigravitySignInMethodChooser
      value={props.value}
      disabled={props.disabled}
      onChange={props.onChange}
    />
  );
}
