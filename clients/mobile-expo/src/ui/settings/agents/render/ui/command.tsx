import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Pressable, View } from "react-native";
import { CollectContext, useEnriches } from "../collect";
import { Content, Run, flatten, wordsOf } from "../content";
import { TextStyleContext, usePalette } from "../context";
import { dimmed, type ElementProps } from "../elements";
import { Input } from "./fields";

interface Search {
  readonly query: string;
  readonly filter: boolean;
  readonly setQuery: (query: string) => void;
  readonly shown: ReadonlySet<string>;
  readonly show: (id: string, shown: boolean) => void;
}
const SearchContext = createContext<Search>({
  query: "",
  filter: false,
  setQuery: () => {},
  shown: new Set(),
  show: () => {},
});

/** A searchable list. An item stays while its words hold every word typed. */
export function Command(
  props: ElementProps & { readonly shouldFilter?: boolean },
) {
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [show] = useState(() => (id: string, on: boolean) => {
    setShown((held) => {
      if (held.has(id) === on) return held;
      const next = new Set(held);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  });
  const filter = props.shouldFilter !== false;
  const search = useMemo(
    () => ({ query, filter, setQuery, shown, show }),
    [query, filter, shown, show],
  );
  useEnriches();
  if (useContext(CollectContext) !== null) return null;
  return (
    <SearchContext.Provider value={search}>
      <View style={{ gap: 14 }}>
        <Content row={false} textual={false} lines={undefined} divided={false}>
          {props.children}
        </Content>
      </View>
    </SearchContext.Provider>
  );
}

export function CommandInput({
  value,
  onValueChange,
  leading: _leading,
  ...props
}: Omit<ElementProps, "value"> & {
  readonly value?: string;
  readonly onValueChange?: (query: string) => void;
  readonly leading?: ReactNode;
}) {
  const { query, setQuery } = useContext(SearchContext);
  return (
    <Input
      {...props}
      value={value ?? query}
      onChange={(event) => {
        setQuery(event.target.value);
        onValueChange?.(event.target.value);
      }}
    />
  );
}

export function CommandList({ children }: ElementProps) {
  return (
    <View style={{ gap: 14 }}>
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {children}
      </Content>
    </View>
  );
}

export function CommandEmpty({ children }: ElementProps) {
  const { shown } = useContext(SearchContext);
  const { colors } = usePalette();
  return shown.size > 0 ? null : (
    <Run style={{ color: colors.muted, textAlign: "center" }} lines={undefined}>
      {children}
    </Run>
  );
}

export function CommandGroup({
  heading,
  children,
}: ElementProps & { readonly heading?: ReactNode }) {
  const { colors } = usePalette();
  return (
    <View style={{ gap: 7 }}>
      {heading !== undefined && heading !== null && (
        <View style={{ paddingHorizontal: 16 }}>
          <Run
            style={{ color: colors.muted, fontSize: 13, fontWeight: "600" }}
            lines={1}
          >
            {heading}
          </Run>
        </View>
      )}
      <View
        style={{
          backgroundColor: colors.row,
          borderRadius: 22,
          borderCurve: "continuous",
          overflow: "hidden",
        }}
      >
        {flatten(children)}
      </View>
    </View>
  );
}

export function CommandItem({
  value,
  keywords,
  onSelect,
  ...props
}: Omit<ElementProps, "value"> & {
  readonly value?: string;
  readonly keywords?: readonly string[];
  readonly onSelect?: (value: string) => void;
}) {
  const id = useId();
  const { colors } = usePalette();
  const { query, filter, show } = useContext(SearchContext);
  const said = value ?? wordsOf(props.children);
  const hay = [said, wordsOf(props.children), ...(keywords ?? [])]
    .join(" ")
    .toLowerCase();
  const matches =
    !filter ||
    query
      .toLowerCase()
      .split(/\s+/)
      .every((word) => hay.includes(word));
  useEffect(() => {
    show(id, matches);
    return () => show(id, false);
  }, [id, matches, show]);
  const text = useMemo(
    () => ({ color: colors.text, fontSize: 17, lineHeight: 22 }),
    [colors],
  );
  if (!matches) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props["aria-label"]}
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled === true}
      onPress={() => onSelect?.(said)}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: 48,
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderBottomWidth: 0.5,
          borderBottomColor: colors.border,
        },
        pressed && { backgroundColor: colors.selected },
        props.disabled === true && dimmed,
      ]}
    >
      <TextStyleContext.Provider value={text}>
        <Content row textual={false} lines={undefined} divided={false}>
          {props.children}
        </Content>
      </TextStyleContext.Provider>
    </Pressable>
  );
}

export const CommandSeparator = () => null;
export const CommandShortcut = () => null;
