import {
  Children,
  createContext,
  isValidElement,
  use,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
} from "react-native";
import { useAppearance } from "../../../appearance";
import { Group, Row as ActionRow, Symbol } from "../../controls";
import { Content, wordsOf } from "../render/content";
import { TextStyleContext } from "../render/context";
import { Card } from "../render/ui/settings";
import { PanelLeadContext } from "./form";

const ADD_ROW = "secrets-inline-add";
const HEAD = 60;
const BOX = 36;

function holdsAdd(node: ReactNode): boolean {
  return (
    isValidElement<{ attributes?: Readonly<Record<string, string>> }>(node) &&
    node.props.attributes?.["data-testid"] === ADD_ROW
  );
}

/** The list's card. Adding a secret is a form of its own above it. */
export function SecretsListFrame(props: {
  readonly label: string;
  readonly testId: string;
  readonly selectable: boolean;
  readonly children: ReactNode;
}) {
  const items = Children.toArray(props.children);
  const rows = items.filter((item) => !holdsAdd(item));
  return (
    <>
      {items.filter(holdsAdd)}
      {rows.length > 0 && (
        <View testID={props.testId} accessibilityLabel={props.label}>
          <Card>
            {/* The first row's own line is above the card. */}
            <View style={styles.rows}>{rows}</View>
          </Card>
        </View>
      )}
    </>
  );
}

interface RowParts {
  readonly date: string | null;
  readonly setDate: (date: string | null) => void;
  readonly setSelecting: (selecting: boolean) => void;
}
const RowPartsContext = createContext<RowParts>({
  date: null,
  setDate: () => {},
  setSelecting: () => {},
});

export function SecretsListRow(props: {
  readonly tinted: boolean;
  readonly attributes: Readonly<Record<`data-${string}`, string>>;
  readonly children: ReactNode;
}) {
  const { colors } = useAppearance();
  const [date, setDate] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const parts = useMemo(() => ({ date, setDate, setSelecting }), [date]);
  return (
    <RowPartsContext value={parts}>
      <View
        testID={props.attributes["data-testid"]}
        style={[
          selecting && { paddingLeft: BOX },
          props.tinted && { backgroundColor: colors.selected },
        ]}
      >
        {props.children}
      </View>
    </RowPartsContext>
  );
}

/** The circle at the row's start while secrets are being picked. */
export function SecretsListRowSelect(props: {
  readonly name: string;
  readonly checked: boolean;
  readonly canSelect: boolean;
  readonly selecting: boolean;
  readonly onToggle: () => void;
}) {
  const { colors } = useAppearance();
  const { setSelecting } = use(RowPartsContext);
  const { selecting, checked, canSelect } = props;
  useLayoutEffect(() => {
    setSelecting(selecting);
    return () => setSelecting(false);
  }, [setSelecting, selecting]);
  if (!selecting) return null;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={props.name}
      accessibilityState={{ checked, disabled: !canSelect }}
      disabled={!canSelect}
      onPress={props.onToggle}
      style={[styles.box, !canSelect && styles.dim]}
    >
      <Symbol
        name={checked ? "checkmark.circle.fill" : "circle"}
        size={23}
        color={checked ? colors.accent : colors.muted}
      />
    </Pressable>
  );
}

/** The secret's name over its date. A press opens the row, or picks it. */
export function SecretsListRowOpener(props: {
  readonly name: string;
  readonly expanded: boolean;
  readonly disabled: boolean;
  readonly tick: {
    readonly canSelect: boolean;
    readonly onToggle: () => void;
  } | null;
  readonly testId: string;
  readonly onToggle: () => void;
}) {
  const { colors } = useAppearance();
  const { date } = use(RowPartsContext);
  const { name, tick, expanded } = props;
  const held = tick === null ? props.disabled : !tick.canSelect;
  return (
    <Pressable
      // Its circle speaks for the row while secrets are being picked.
      accessibilityElementsHidden={tick !== null}
      accessibilityRole={held ? undefined : "button"}
      accessibilityLabel={date === null ? name : `${name}, updated ${date}`}
      accessibilityState={held ? undefined : { expanded }}
      testID={props.testId}
      disabled={held}
      onPress={tick === null ? props.onToggle : tick.onToggle}
      style={({ pressed }) => [
        styles.head,
        pressed && { backgroundColor: colors.selected },
        tick?.canSelect === false && styles.dim,
      ]}
    >
      <View style={[styles.line, { backgroundColor: colors.border }]} />
      <View style={styles.name}>
        <Text
          numberOfLines={2}
          style={[styles.mono, { color: colors.text, flexShrink: 1 }]}
        >
          {name}
        </Text>
        {tick === null && !held && (
          <Symbol
            name={expanded ? "chevron.down" : "chevron.right"}
            size={11}
            color={colors.muted}
          />
        )}
      </View>
      {date !== null && (
        <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 18 }}>
          {date}
        </Text>
      )}
    </Pressable>
  );
}

export function SecretsListRowState(props: {
  readonly subject: string;
  readonly tone: "muted" | "success" | "foreground";
  readonly children: ReactNode;
}) {
  const { colors } = useAppearance();
  const ink =
    props.tone === "success"
      ? colors.success
      : props.tone === "muted"
        ? colors.muted
        : colors.text;
  const text = useMemo<TextStyle>(
    () => ({ color: ink, fontSize: 13, lineHeight: 18 }),
    [ink],
  );
  return (
    <TextStyleContext.Provider value={text}>
      <View accessibilityLiveRegion="polite" style={styles.state}>
        <Content row textual={false} lines={undefined} divided={false}>
          {props.children}
        </Content>
      </View>
    </TextStyleContext.Provider>
  );
}

/** The row's opener draws the date under the name. */
export function SecretsListRowDate(props: { readonly children: ReactNode }) {
  const { setDate } = use(RowPartsContext);
  const date = wordsOf(props.children);
  useLayoutEffect(() => {
    setDate(date);
    return () => setDate(null);
  }, [setDate, date]);
  return null;
}

export function SecretsListRowMenu(props: { readonly children: ReactNode }) {
  return <View style={styles.menu}>{props.children}</View>;
}

/** What opens under the name: lines in the row, or a form in a sheet. */
export function SecretsListRowUnder(props: {
  readonly testId: string;
  readonly panel: boolean;
  readonly children: ReactNode;
}) {
  const parts = Children.toArray(props.children);
  const form = props.panel ? parts.pop() : null;
  const lines = (
    <Content row={false} textual={false} lines={undefined} divided={false}>
      {parts}
    </Content>
  );
  return props.panel ? (
    <PanelLeadContext value={parts.length === 0 ? null : lines}>
      {form}
    </PanelLeadContext>
  ) : (
    <View testID={props.testId} style={styles.under}>
      {lines}
    </View>
  );
}

export function SecretsListReadFailure(props: {
  readonly inList: boolean;
  readonly text: string;
  readonly onRetry: () => void;
}) {
  return (
    <Group>
      <ActionRow label={props.text} symbol="exclamationmark.triangle" />
      <ActionRow
        label="Retry"
        symbol="arrow.clockwise"
        chevron={false}
        onPress={props.onRetry}
      />
    </Group>
  );
}

const styles = StyleSheet.create({
  rows: { marginTop: -StyleSheet.hairlineWidth },
  line: {
    position: "absolute",
    top: 0,
    left: 16,
    right: 0,
    height: StyleSheet.hairlineWidth,
  },
  head: {
    minHeight: HEAD,
    justifyContent: "center",
    gap: 2,
    paddingVertical: 10,
    paddingLeft: 16,
    paddingRight: 56,
  },
  name: { flexDirection: "row", alignItems: "center", gap: 7 },
  mono: { fontFamily: "Menlo", fontSize: 15, lineHeight: 20 },
  box: {
    position: "absolute",
    zIndex: 1,
    top: 0,
    left: 0,
    width: BOX + 16,
    height: HEAD,
    paddingLeft: 16,
    justifyContent: "center",
  },
  state: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginTop: -4,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  menu: {
    position: "absolute",
    top: 0,
    right: 6,
    width: 44,
    height: HEAD,
    alignItems: "center",
    justifyContent: "center",
  },
  under: { paddingHorizontal: 16, paddingBottom: 14 },
  dim: { opacity: 0.45 },
});
