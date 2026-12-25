import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text } from "react-native";
import { useAppearance } from "../../../appearance";
import {
  confirmDestructive,
  Field,
  Group,
  MainButton,
  Row,
  Segments,
} from "../../controls";
import { useSettings } from "../../frame";
import { SaveAndNext, type FieldStep } from "./next";

/** What a write came to: `null` saved, else the line that says why it did not. */
export type Written = Promise<string | null>;

/** `false` once the sheet is gone, so a late answer never closes another page. */
function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

export interface SheetWrite {
  readonly writing: boolean;
  /** The write under way is an `advance`. */
  readonly advancing: boolean;
  readonly problem: string | null;
  readonly setProblem: (problem: string | null) => void;
  /** Closes the sheet once the write has saved. */
  readonly write: (action: () => Written) => Promise<void>;
  /** Leaves what follows a saved write to `saved`. */
  readonly advance: (action: () => Written, saved: () => void) => Promise<void>;
}

/** One write at a time from a sheet. One swiped away meanwhile does nothing more. */
export function useSheetWrite(): SheetWrite {
  const { back } = useSettings();
  const mounted = useMounted();
  const [doing, setDoing] = useState<"write" | "advance" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  async function run(
    what: "write" | "advance",
    action: () => Written,
    saved: () => void,
  ) {
    if (doing !== null) return;
    setDoing(what);
    setProblem(null);
    const line = await action();
    if (!mounted.current) return;
    setDoing(null);
    if (line === null) saved();
    else setProblem(line);
  }
  return {
    writing: doing !== null,
    advancing: doing === "advance",
    problem,
    setProblem,
    write: (action) => run("write", action, back),
    advance: (action, saved) => run("advance", action, saved),
  };
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function nameProblem(name: string, taken: readonly string[]): string | null {
  if (!NAME.test(name)) return "Name must match /^[A-Za-z_][A-Za-z0-9_]*$/.";
  return taken.includes(name) ? `${name} already exists.` : null;
}

const modes = ["set", "unset"] as const;
type Mode = (typeof modes)[number];

export interface VariableForm {
  /** `null` adds one. */
  readonly name: string | null;
  readonly value: string | null;
  readonly placeholder: string;
  /** Names an added variable may not take. */
  readonly taken: readonly string[];
  /** The value may be "Unset": the variable is removed from what is inherited. */
  readonly allowUnset: boolean;
  /** Says when the value starts or ends with spaces, and offers to trim it. */
  readonly noticesSpaces: boolean;
  readonly saveLabel: string;
  readonly note: ReactNode;
  readonly save: (name: string, value: string | null) => Written;
  readonly remove: {
    readonly label: string;
    readonly title: string;
    readonly message: string;
    readonly action: string;
    readonly run: () => Written;
  } | null;
}

export function VariableSheet({
  form,
  step,
}: {
  form: VariableForm;
  /** Offers "Save and next"; null where there is no next host. */
  step: FieldStep | null;
}) {
  const { colors } = useAppearance();
  const sheet = useSheetWrite();
  const { writing, advancing, problem, setProblem, write } = sheet;
  const [name, setName] = useState(form.name ?? "");
  const [value, setValue] = useState(form.value ?? "");
  const [mode, setMode] = useState<Mode>(
    form.name !== null && form.value === null ? "unset" : "set",
  );
  const next = mode === "unset" ? null : value;
  const { remove } = form;
  const unchanged =
    form.name === null ? name.trim().length === 0 : next === form.value;
  const padded = form.noticesSpaces && mode === "set" && value !== value.trim();

  function save() {
    const typed = name.trim();
    const wrong = form.name === null ? nameProblem(typed, form.taken) : null;
    if (wrong !== null) setProblem(wrong);
    else void write(() => form.save(typed, next));
  }

  return (
    <>
      {form.allowUnset && (
        <Segments
          label="Value"
          options={modes}
          value={mode}
          display={(option) => (option === "set" ? "Set" : "Unset")}
          onChange={setMode}
        />
      )}
      <Group footer={form.note}>
        {form.name === null && (
          <Field
            label="Name"
            placeholder={form.placeholder}
            value={name}
            onChange={setName}
            autoFocus
            disabled={writing}
          />
        )}
        {mode === "set" ? (
          <Field
            label={form.name === null ? "Value" : `Value for ${form.name}`}
            placeholder="value"
            value={value}
            onChange={setValue}
            multiline={/[\r\n]/.test(value)}
            autoFocus={form.name !== null}
            disabled={writing}
          />
        ) : (
          <Row label="not set" disabled />
        )}
      </Group>
      {padded && (
        <Group footer="Leading or trailing spaces are part of this value — the CLI receives it exactly as written.">
          <Row
            label="Trim spaces"
            chevron={false}
            onPress={() => setValue(value.trim())}
          />
        </Group>
      )}
      {problem !== null && <Problem>{problem}</Problem>}
      <MainButton
        label={form.saveLabel}
        busy={writing && !advancing}
        disabled={unchanged || advancing}
        onPress={save}
      />
      {step !== null && (
        <SaveAndNext
          step={step}
          sheet={sheet}
          disabled={unchanged}
          save={() => form.save(name.trim(), next)}
        />
      )}
      {remove !== null && (
        <Pressable
          accessibilityRole="button"
          disabled={writing}
          onPress={() =>
            confirmDestructive({
              title: remove.title,
              message: remove.message,
              action: remove.action,
              onConfirm: () => void write(remove.run),
            })
          }
          style={{ alignItems: "center", padding: 12 }}
        >
          <Text style={{ color: colors.error, fontSize: 17 }}>
            {remove.label}
          </Text>
        </Pressable>
      )}
    </>
  );
}

export function Problem({ children }: { children: string }) {
  const { colors } = useAppearance();
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={{ color: colors.error, fontSize: 15, paddingHorizontal: 16 }}
    >
      {children}
    </Text>
  );
}
