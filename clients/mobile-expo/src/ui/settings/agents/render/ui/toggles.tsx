import { selectionAsync } from "expo-haptics";
import { SymbolView, type SFSymbol } from "expo-symbols";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Pressable, Switch as SystemSwitch, View } from "react-native";
import { CollectContext, useEnriches } from "../collect";
import { Content } from "../content";
import { useElementState, usePalette } from "../context";
import {
  accessibilityOf,
  dimmed,
  unspoken,
  useHeldPress,
  type ElementProps,
} from "../elements";
import { useHandle } from "../handle";
import { resolveClasses } from "../style";
import { useLabelled } from "./label";

type Own<Name extends keyof ElementProps> = Omit<ElementProps, Name>;

interface SwitchProps extends Own<"checked"> {
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
}

export function Switch(props: SwitchProps) {
  const { colors } = usePalette();
  const { disabled } = useElementState(props.disabled === true);
  const [held, setHeld] = useState(props.defaultChecked === true);
  const checked = props.checked ?? held;
  const change = (next: boolean) => {
    setHeld(next);
    props.onCheckedChange?.(next);
  };
  const reason = useHeldPress(disabled, undefined);
  useLabelled(props.id, () => {
    if (!disabled) change(!checked);
  });
  useHandle(props.ref, () => change(!checked), "");
  useEnriches();
  if (useContext(CollectContext) !== null) return null;
  const control = (
    <SystemSwitch
      accessibilityLabel={props["aria-label"]}
      testID={props["data-testid"]}
      disabled={disabled}
      trackColor={{ true: colors.success, false: undefined }}
      value={checked}
      onValueChange={change}
    />
  );
  return reason === undefined ? (
    control
  ) : (
    <Pressable accessible={false} onPress={reason}>
      <View pointerEvents="none">{control}</View>
    </Pressable>
  );
}

function Mark({
  name,
  on,
  off,
}: {
  name: SFSymbol;
  on: boolean;
  off: boolean;
}) {
  const { colors } = usePalette();
  return (
    <View style={off ? dimmed : null}>
      <SymbolView
        {...unspoken}
        name={name}
        size={22}
        tintColor={on ? colors.accent : colors.muted}
        style={{ width: 22, height: 22 }}
      />
    </View>
  );
}

interface CheckboxProps extends Own<"checked"> {
  readonly checked?: boolean | "indeterminate";
  readonly defaultChecked?: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
}

export function Checkbox(props: CheckboxProps) {
  const { disabled } = useElementState(props.disabled === true);
  const [held, setHeld] = useState(props.defaultChecked === true);
  const checked = props.checked ?? held;
  const toggle = () => {
    if (disabled) return;
    void selectionAsync();
    const next = checked !== true;
    setHeld(next);
    props.onCheckedChange?.(next);
  };
  const press = useHeldPress(disabled, toggle);
  useLabelled(props.id, toggle);
  useHandle(props.ref, toggle, "");
  useEnriches();
  if (useContext(CollectContext) !== null) return null;
  return (
    <Pressable
      accessibilityLabel={props["aria-label"]}
      accessibilityRole="checkbox"
      accessibilityState={{
        checked: checked === "indeterminate" ? "mixed" : checked,
        disabled,
      }}
      testID={props["data-testid"]}
      hitSlop={11}
      onPress={press}
    >
      <Mark
        name={
          checked === "indeterminate"
            ? "minus.circle.fill"
            : checked
              ? "checkmark.circle.fill"
              : "circle"
        }
        on={checked !== false}
        off={disabled}
      />
    </Pressable>
  );
}

const RadioContext = createContext<{
  readonly value: string | null;
  readonly disabled: boolean;
  readonly pick: (value: string) => void;
}>({ value: null, disabled: false, pick: () => {} });

interface RadioGroupProps extends Own<"value" | "defaultValue"> {
  readonly value?: string | null;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly orientation?: string;
}

export function RadioGroup({
  value: given,
  defaultValue,
  onValueChange,
  ...props
}: RadioGroupProps) {
  const { children } = props;
  const disabled = props.disabled === true;
  const [held, setHeld] = useState(defaultValue ?? null);
  const value = given === undefined ? held : given;
  const { box, divided } = resolveClasses(props.className, usePalette(), {
    disabled: false,
    onPage: false,
  });
  const context = useMemo(
    () => ({
      value,
      disabled,
      pick: (next: string) => {
        setHeld(next);
        onValueChange?.(next);
      },
    }),
    [value, disabled, onValueChange],
  );
  return (
    <RadioContext.Provider value={context}>
      <View
        {...accessibilityOf(props)}
        accessibilityRole="radiogroup"
        style={[{ gap: 10 }, box]}
      >
        <Content
          row={box.flexDirection === "row"}
          textual={false}
          lines={undefined}
          divided={divided}
        >
          {children}
        </Content>
      </View>
    </RadioContext.Provider>
  );
}

interface RadioProps extends Own<"value"> {
  readonly value: string;
}

function useRadio(props: RadioProps) {
  const group = useContext(RadioContext);
  const { disabled } = useElementState(
    group.disabled || props.disabled === true,
  );
  const checked = group.value === props.value;
  const pick = () => {
    if (disabled || checked) return;
    void selectionAsync();
    group.pick(props.value);
  };
  useLabelled(props.id, pick);
  useHandle(props.ref, pick, "");
  return { checked, disabled, press: useHeldPress(disabled, pick) };
}

export function RadioGroupItem(props: RadioProps) {
  const { checked, disabled, press } = useRadio(props);
  return (
    <Pressable
      accessibilityLabel={props["aria-label"]}
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled }}
      testID={props["data-testid"]}
      hitSlop={11}
      onPress={press}
    >
      <Mark
        name={checked ? "checkmark.circle.fill" : "circle"}
        on={checked}
        off={disabled}
      />
    </Pressable>
  );
}

export function RadioGroupTile(
  props: RadioProps & { readonly children?: ReactNode },
) {
  const { colors } = usePalette();
  const { checked, disabled, press } = useRadio(props);
  return (
    <Pressable
      accessibilityLabel={props["aria-label"]}
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled }}
      onPress={press}
      style={[
        {
          minHeight: 44,
          minWidth: 60,
          flexGrow: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: 10,
          borderRadius: 12,
          borderCurve: "continuous",
          borderWidth: 1.5,
          borderColor: checked ? colors.accent : "transparent",
          backgroundColor: colors.fill,
        },
        disabled && dimmed,
      ]}
    >
      <Content row textual={false} lines={1} divided={false}>
        {props.children}
      </Content>
    </Pressable>
  );
}
