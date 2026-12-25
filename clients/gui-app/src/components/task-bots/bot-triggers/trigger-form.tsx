import { useState } from "react";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  shownLabel,
  triggerParameterLabel,
  withParameter,
  withTriggerToggled,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";

export function TriggerEditor(props: {
  readonly descriptor: ConnectorBindingSchema;
  readonly triggers: readonly TriggerDraft[];
  readonly disabled: boolean;
  readonly idPrefix: string;
  readonly listKey: string;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {props.descriptor.triggers
        .filter((def) => !def.addressesBot)
        .map((definition) => {
          const selected = props.triggers.some(
            (trigger) => trigger.kind === definition.kind,
          );
          return (
            <div key={definition.kind} className="flex flex-col gap-1.5">
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={selected}
                  disabled={props.disabled}
                  data-testid={`bot-trigger-kind-${props.idPrefix}-${definition.kind}`}
                  onCheckedChange={(value) => {
                    if (value === "indeterminate") return;
                    props.onTriggers(
                      withTriggerToggled(
                        props.triggers,
                        definition.kind,
                        value,
                      ),
                    );
                  }}
                />
                <span className="min-w-0 text-ui-sm text-foreground">
                  {shownLabel(definition.label, definition.kind)}
                </span>
              </label>
              {selected
                ? definition.parameters.map((parameter) => (
                    <ParameterField
                      key={parameter.key}
                      kind={definition.kind}
                      parameterKey={parameter.key}
                      parameterType={parameter.type}
                      triggers={props.triggers}
                      disabled={props.disabled}
                      idPrefix={props.idPrefix}
                      listKey={props.listKey}
                      onTriggers={props.onTriggers}
                    />
                  ))
                : null}
            </div>
          );
        })}
    </div>
  );
}

function ParameterField(props: {
  readonly kind: string;
  readonly parameterKey: string;
  readonly parameterType: "string" | "number" | "boolean" | "string-list";
  readonly triggers: readonly TriggerDraft[];
  readonly disabled: boolean;
  readonly idPrefix: string;
  readonly listKey: string;
  readonly onTriggers: (triggers: readonly TriggerDraft[]) => void;
}) {
  const parameterType = props.parameterType;
  const label = triggerParameterLabel(props.parameterKey);
  const current = props.triggers.find((trigger) => trigger.kind === props.kind)
    ?.parameters[props.parameterKey];
  const setValue = (
    value: string | number | boolean | readonly string[] | undefined,
  ) => {
    props.onTriggers(
      withParameter(props.triggers, props.kind, props.parameterKey, value),
    );
  };
  if (parameterType === "boolean") {
    return (
      <label className="flex items-center gap-2">
        <Checkbox
          checked={current === true}
          disabled={props.disabled}
          data-testid={`bot-trigger-param-${props.idPrefix}-${props.kind}-${props.parameterKey}`}
          onCheckedChange={(value) => {
            if (value === "indeterminate") return;
            setValue(value);
          }}
        />
        <span className="min-w-0 text-ui-sm text-foreground">{label}</span>
      </label>
    );
  }
  if (parameterType === "string-list") {
    const listed = Array.isArray(current)
      ? current.filter(isString)
      : undefined;
    return (
      <StringListParameter
        label={label}
        value={listed}
        disabled={props.disabled}
        listKey={props.listKey}
        onValue={setValue}
      />
    );
  }
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-ui-sm font-medium text-foreground">{label}</span>
      <Input
        size="sm"
        variant="default"
        type={parameterType === "number" ? "number" : "text"}
        disabled={props.disabled}
        value={inputValue(current, parameterType)}
        data-testid={`bot-trigger-param-${props.idPrefix}-${props.kind}-${props.parameterKey}`}
        onChange={(event) => {
          setValue(readInput(event.target.value, parameterType));
        }}
      />
    </label>
  );
}

function StringListParameter(props: {
  readonly label: string;
  readonly value: readonly string[] | undefined;
  readonly disabled: boolean;
  readonly listKey: string;
  readonly onValue: (value: readonly string[]) => void;
}) {
  const [seen, setSeen] = useState(props.listKey);
  const [text, setText] = useState(() => joined(props.value));
  if (seen !== props.listKey) {
    setSeen(props.listKey);
    setText(joined(props.value));
  }
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-ui-sm font-medium text-foreground">
        {props.label}
      </span>
      <Input
        size="sm"
        variant="default"
        type="text"
        disabled={props.disabled}
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          props.onValue(
            next
              .split(",")
              .map((part) => part.trim())
              .filter((part) => part.length > 0),
          );
        }}
      />
    </label>
  );
}

function joined(value: readonly string[] | undefined): string {
  return value === undefined ? "" : value.join(", ");
}

function isString(value: string | number | boolean | null): value is string {
  return typeof value === "string";
}

function inputValue(
  current: TriggerDraft["parameters"][string] | undefined,
  parameterType: "string" | "number",
): string {
  if (parameterType === "number") {
    return typeof current === "number" ? String(current) : "";
  }
  return typeof current === "string" ? current : "";
}

function readInput(
  raw: string,
  parameterType: "string" | "number",
): string | number | undefined {
  if (parameterType === "string") return raw;
  if (raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}
