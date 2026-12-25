import Segments from "@expo/ui/community/segmented-control";
import { selectionAsync } from "expo-haptics";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { View } from "react-native";
import type { SegmentedControl as Reference } from "@/components/layout-editor/inspector/segmented-control";
import { RowOffContext } from "@/components/layout-editor/inspector/layout-form-host";
import type { SettingsSegmentedControl as SettingsReference } from "@/components/settings/controls/settings-segmented-control";
import { CollectContext, ENTRY, useCollector, useDeclared } from "../collect";
import { Content, flatten, symbolIn, wordsOf } from "../content";
import { useElementState, useInPlace, usePalette } from "../context";
import { dimmed, type ElementProps } from "../elements";
import { resolveClasses } from "../style";
import { Pills } from "./strip";

const TabsContext = createContext<{
  readonly value: string | null;
  readonly pick: (value: string) => void;
}>({ value: null, pick: () => {} });

interface TabsProps extends Omit<ElementProps, "value" | "defaultValue"> {
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly orientation?: string;
}

export function Tabs(props: TabsProps) {
  const { onValueChange } = props;
  const [held, setHeld] = useState(props.defaultValue ?? null);
  const value = props.value ?? held;
  const palette = usePalette();
  const box = useInPlace(
    resolveClasses(props.className, palette, { disabled: false, onPage: true })
      .box,
  );
  const context = useMemo(
    () => ({
      value,
      pick: (next: string) => {
        setHeld(next);
        if (next !== value) onValueChange?.(next);
      },
    }),
    [value, onValueChange],
  );
  return (
    <TabsContext.Provider value={context}>
      <View style={[{ gap: 16 }, box, { flexDirection: "column" }]}>
        <Content row={false} textual={false} lines={undefined} divided={false}>
          {props.children}
        </Content>
      </View>
    </TabsContext.Provider>
  );
}

/** Letters that fit a segmented control on a phone. Segments are as wide as the longest. */
const SEGMENT_LETTERS = 38;

export function TabsList({ children, ...props }: ElementProps) {
  const { dark } = usePalette();
  const { value, pick } = useContext(TabsContext);
  const { collector, entries } = useCollector();
  const declared = (
    <CollectContext.Provider value={collector}>
      {children}
    </CollectContext.Provider>
  );
  const titles = entries.map((entry) => entry.title);
  const letters = Math.max(0, ...titles.map((title) => title.length));
  const short =
    entries.length <= 4 &&
    entries.every((entry) => !entry.disabled) &&
    entries.length * letters <= SEGMENT_LETTERS;
  const choose = (next: string | null | undefined) => {
    if (next === null || next === undefined || next === value) return;
    void selectionAsync();
    pick(next);
  };
  if (entries.length < 2) return declared;
  return (
    <>
      {declared}
      {short ? (
        <Segments
          accessibilityLabel={props["aria-label"]}
          appearance={dark ? "dark" : "light"}
          // It takes its width from the box around it, which in a row has none.
          style={{ minWidth: entries.length * (letters * 7.5 + 22) }}
          values={titles}
          selectedIndex={entries.findIndex((entry) => entry.value === value)}
          onChange={({ nativeEvent }) =>
            choose(entries[nativeEvent.selectedSegmentIndex]?.value)
          }
        />
      ) : (
        <Pills
          label={props["aria-label"]}
          entries={entries.map((entry) => ({
            ...entry,
            selected: entry.value === value,
          }))}
          onPick={(entry) => pick(entry.value ?? "")}
        />
      )}
    </>
  );
}

export function TabsRow({ children }: ElementProps) {
  return (
    <View style={{ gap: 12 }}>
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {children}
      </Content>
    </View>
  );
}

export function TabsTrigger(
  props: Omit<ElementProps, "value"> & {
    readonly value: string;
    readonly children?: ReactNode;
  },
) {
  const { value } = useContext(TabsContext);
  const { disabled } = useElementState(props.disabled === true);
  const words = wordsOf(props.children);
  useDeclared(useContext(CollectContext), {
    ...ENTRY,
    title: words.length > 0 ? words : (props["aria-label"] ?? props.value),
    symbol: symbolIn(flatten(props.children)),
    value: props.value,
    selected: value === props.value,
    disabled,
  });
  return null;
}

export function TabsContent(
  props: Omit<ElementProps, "value"> & {
    readonly value: string;
    readonly forceMount?: boolean;
  },
) {
  const { value } = useContext(TabsContext);
  const palette = usePalette();
  const box = useInPlace(
    resolveClasses(props.className, palette, { disabled: false, onPage: true })
      .box,
  );
  const shown = value === props.value;
  if (!shown && props.forceMount !== true) return null;
  return (
    <View
      style={[
        { gap: 16 },
        box,
        { flexDirection: "column", display: shown ? "flex" : "none" },
      ]}
    >
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {props.children}
      </Content>
    </View>
  );
}

export {
  TabsList as List,
  Tabs as Root,
  TabsContent as Content,
  TabsTrigger as Trigger,
};

/** One of a few values, as a segmented control. */
export function SegmentedControl({
  options,
  value,
  onChange,
  ariaLabel,
  disabled,
}: ComponentProps<typeof Reference>) {
  const above = useContext(RowOffContext);
  const off = useElementState(above || disabled === true).disabled;
  return (
    <View style={off && [dimmed, { pointerEvents: "none" }]}>
      <Tabs value={value} onValueChange={onChange}>
        <TabsList aria-label={ariaLabel}>
          {options.map((option) => (
            <TabsTrigger
              key={option.value}
              value={option.value}
              disabled={option.disabled === true}
            >
              {option.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </View>
  );
}

/** The same choice on a settings page, where no value may be picked yet. */
export function SettingsSegmentedControl<Value extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
}: ComponentProps<typeof SettingsReference<Value>>) {
  return (
    <SegmentedControl
      value={value ?? ""}
      options={options.map((option) => ({
        value: option.value,
        label:
          option.count === undefined
            ? option.label
            : `${option.label} ${option.count}`,
        disabled: option.disabled,
      }))}
      onChange={(next) => {
        const picked = options.find((option) => option.value === next);
        if (picked !== undefined) onChange(picked.value);
      }}
      ariaLabel={ariaLabel}
      disabled={disabled}
    />
  );
}
