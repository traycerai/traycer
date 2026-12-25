import { useState, type ComponentProps, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type {
  SettingsDetailHeader as ReferenceHeader,
  SettingsMasterDetail as ReferenceDetail,
  SettingsMasterItem as ReferenceItem,
} from "@/components/settings/settings-master-detail";
import { Content, flatten } from "../content";
import { RailContext, usePalette } from "../context";
import { BackSlotContext, usePageBar, usePageTitle } from "../page";
import { Select, SelectContent, SelectItem, SelectTrigger } from "./menus";
import { Card, Quiet } from "./settings";

/**
 * A page's parts and the one that is open. The list is a card of rows; the
 * open part takes the page, with the navigation bar's own way back.
 */
export function SettingsMasterDetail({
  mobileSelect,
  phoneDetailHidden,
  children,
}: ComponentProps<typeof ReferenceDetail>) {
  const [inBar, setInBar] = useState(false);
  if (phoneDetailHidden)
    return (
      <Card>
        <RailContext.Provider value>{mobileSelect}</RailContext.Provider>
      </Card>
    );
  return (
    <View style={styles.page}>
      <BackSlotContext.Provider value={setInBar}>
        <View style={inBar && styles.gone}>
          <Content
            row={false}
            textual={false}
            lines={undefined}
            divided={false}
          >
            {mobileSelect}
          </Content>
        </View>
      </BackSlotContext.Provider>
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {children}
      </Content>
    </View>
  );
}

const shows = (node: ReactNode): boolean => flatten(node).length > 0;

export function SettingsDetailHeader({
  title,
  badge,
  description,
  footer,
  action,
}: ComponentProps<typeof ReferenceHeader>) {
  const { colors } = usePalette();
  const inBar = usePageBar() !== null;
  usePageTitle(title);
  const name = (
    <Text
      accessibilityRole="header"
      style={[styles.name, { color: colors.text }]}
    >
      {title}
    </Text>
  );
  return (
    <View style={styles.header}>
      {shows(action) || shows(badge) ? (
        <Card>
          <View style={styles.row}>
            <View style={styles.words}>
              {name}
              <Content row textual={false} lines={undefined} divided={false}>
                {badge}
              </Content>
            </View>
            <Content row textual={false} lines={undefined} divided={false}>
              {action}
            </Content>
          </View>
        </Card>
      ) : (
        !inBar && name
      )}
      <Quiet inset={16}>{description}</Quiet>
      {shows(footer) && (
        <View style={styles.footer}>
          <Content
            row={false}
            textual={false}
            lines={undefined}
            divided={false}
          >
            {footer}
          </Content>
        </View>
      )}
    </View>
  );
}

export function SettingsMasterItem({
  icon,
  label,
  trailing,
  detail,
}: ComponentProps<typeof ReferenceItem>) {
  const { colors } = usePalette();
  return (
    <View style={styles.item}>
      <Content row textual={false} lines={undefined} divided={false}>
        {icon}
      </Content>
      <View style={styles.itemWords}>
        <Text style={[styles.name, { color: colors.text }]}>{label}</Text>
        {detail !== null && <Quiet inset={0}>{detail}</Quiet>}
      </View>
      <Content row textual={false} lines={undefined} divided={false}>
        {trailing}
      </Content>
    </View>
  );
}

interface Option<Value extends string> {
  readonly value: Value;
  readonly label: string;
  readonly icon: ReactNode;
  readonly trailing: ReactNode;
  readonly detail: string | null;
}

export function SettingsMasterSelect<Value extends string>({
  label,
  value,
  options,
  onSelect,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly Option<Value>[];
  readonly onSelect: (value: Value) => void;
}) {
  const current = options.find((option) => option.value === value);
  return (
    <Select
      value={value}
      onValueChange={(next: string) => {
        const match = options.find((option) => option.value === next);
        if (match !== undefined) onSelect(match.value);
      }}
    >
      <SelectTrigger aria-label={label} className="w-full">
        {current?.label}
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const styles = StyleSheet.create({
  page: { gap: 20 },
  gone: { display: "none" },
  header: { gap: 7 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  words: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
    rowGap: 4,
  },
  item: { flexDirection: "row", alignItems: "center", gap: 12 },
  itemWords: { flex: 1 },
  name: { fontSize: 17, lineHeight: 22 },
  footer: { paddingHorizontal: 16 },
});
