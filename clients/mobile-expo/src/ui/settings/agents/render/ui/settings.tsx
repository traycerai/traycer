import { useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { PersonalPageHeaderStatus } from "@/components/settings/personal/personal-page-frame";
import { SettingsRowDescriptionContext } from "@/components/settings/settings-row-description";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";
import type {
  SettingsGroupDefinition,
  SettingsRowDefinition,
} from "@/lib/settings-search/settings-definitions";
import { AnchorContext } from "../../../frame";
import { useCollector } from "../collect";
import { Content, flatten, hasWords, isRun, Run } from "../content";
import { SurfaceContext, TextStyleContext, usePalette } from "../context";
import { BarContext } from "./bar";
import { Button } from "./button";
import { RevertIcon } from "../icons";
import { usePageBar } from "../page";

/** The quiet words of a page: its introduction, a row's second line. */
export function Quiet({
  children,
  inset,
}: {
  children: ReactNode;
  inset: number;
}) {
  const { colors } = usePalette();
  const above = useContext(TextStyleContext);
  const items = flatten(children);
  const text = useMemo(
    () => ({ ...above, color: colors.muted, fontSize: 13, lineHeight: 18 }),
    [above, colors],
  );
  if (items.length === 0) return null;
  return (
    <TextStyleContext.Provider value={text}>
      <View style={{ gap: 6, paddingHorizontal: inset }}>
        {isRun(items) ? (
          <Run style={{}} lines={undefined}>
            {children}
          </Run>
        ) : (
          <Content
            row={false}
            textual={false}
            lines={undefined}
            divided={false}
          >
            {children}
          </Content>
        )}
      </View>
    </TextStyleContext.Provider>
  );
}

export function SettingsGroup({
  group,
  showTitle,
  titleStatus,
  tone,
  dataTestId,
  children,
}: {
  readonly group: SettingsGroupDefinition;
  readonly showTitle: boolean;
  readonly titleStatus?: ReactNode;
  readonly tone: "default" | "danger";
  readonly dataTestId: string | undefined;
  readonly children: ReactNode;
  readonly fill: boolean;
}) {
  const { colors } = usePalette();
  return (
    <View testID={dataTestId} style={{ gap: 7 }}>
      {showTitle && (
        <View style={styles.title}>
          <Text
            accessibilityRole="header"
            style={{
              color: tone === "danger" ? colors.danger : colors.muted,
              fontSize: 15,
              fontWeight: "600",
              flexShrink: 1,
            }}
          >
            {group.label}
          </Text>
          <Content row textual={false} lines={undefined} divided={false}>
            {titleStatus}
          </Content>
        </View>
      )}
      <Card>{children}</Card>
    </View>
  );
}

/** An inset grouped card. Its rows draw a line below; the last one is cut off. */
export function Card({ children }: { children: ReactNode }) {
  const { colors } = usePalette();
  return (
    <SurfaceContext.Provider value="card">
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <View style={{ marginBottom: -StyleSheet.hairlineWidth }}>
          <Content
            row={false}
            textual={false}
            lines={undefined}
            divided={false}
          >
            {children}
          </Content>
        </View>
      </View>
    </SurfaceContext.Provider>
  );
}

const drawn = (node: ReactNode): boolean => flatten(node).length > 0;

export function SettingsRow({
  row,
  status,
  hint,
  control,
  controlSpansLine,
  details,
  onRevert,
}: {
  readonly row: SettingsRowDefinition;
  readonly status?: ReactNode;
  readonly hint?: ReactNode;
  readonly control: ReactNode;
  readonly controlSpansLine?: boolean;
  readonly details?: ReactNode;
  readonly onRevert?: (() => void) | undefined;
  readonly wideControl?: boolean | undefined;
}) {
  const { colors } = usePalette();
  const wanted = useContext(AnchorContext);
  const lead = status === undefined ? row.description : status;
  const label = useMemo(
    () => ({ color: colors.text, fontSize: 17, lineHeight: 22 }),
    [colors],
  );
  return (
    <View
      style={[
        styles.row,
        {
          borderBottomColor: colors.border,
          backgroundColor:
            row.anchor !== null && row.anchor === wanted
              ? colors.selected
              : undefined,
        },
      ]}
    >
      <View style={controlSpansLine === true ? styles.stacked : styles.line}>
        <View style={controlSpansLine === true ? null : styles.words}>
          <View style={styles.name}>
            <Text style={[label, { flexShrink: 1 }]}>{row.label}</Text>
            {onRevert !== undefined && (
              <Button
                variant="muted"
                size="icon-xs"
                aria-label={`Revert ${row.label}`}
                onClick={onRevert}
              >
                <RevertIcon />
              </Button>
            )}
          </View>
          {drawn(lead) && <Quiet inset={0}>{lead}</Quiet>}
          {drawn(hint) && (
            <Text
              style={{ color: colors.notice, fontSize: 13, lineHeight: 18 }}
            >
              {hasWords(flatten(hint)) ? hint : null}
            </Text>
          )}
        </View>
        <SettingsRowDescriptionContext.Provider value={undefined}>
          <View style={controlSpansLine === true ? null : styles.control}>
            <Content row textual={false} lines={undefined} divided={false}>
              {control}
            </Content>
          </View>
        </SettingsRowDescriptionContext.Provider>
      </View>
      {drawn(details) && (
        <Content row={false} textual={false} lines={undefined} divided={false}>
          {details}
        </Content>
      )}
    </View>
  );
}

/**
 * A page's own frame. The navigation bar already holds its title, so this
 * draws what goes under it and lifts its actions into the bar.
 */
export function SettingsPanelShell({
  scopeControl,
  description,
  headerAction,
  headerControls,
  tabs,
  children,
}: {
  readonly title: string;
  readonly titleInfo?: ReactNode;
  readonly scopeControl?: ReactNode;
  readonly description?: ReactNode;
  readonly headerAction?: ReactNode;
  readonly headerControls?: ReactNode;
  readonly tabs?: ReactNode;
  readonly fillHeight?: boolean;
  readonly growWithContent?: boolean;
  readonly wide?: boolean;
  readonly bodyClassName?: string;
  readonly children: ReactNode;
}) {
  return (
    <View style={{ gap: 20 }}>
      {drawn(description) && <Quiet inset={16}>{description}</Quiet>}
      <PersonalPageHeaderStatus />
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {scopeControl}
      </Content>
      <HeaderActions>{headerAction}</HeaderActions>
      <HeaderActions>{headerControls}</HeaderActions>
      {tabs}
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {children}
      </Content>
    </View>
  );
}

/** A page's actions, in the navigation bar; what cannot go there stays here. */
export function HeaderActions({ children }: { children: ReactNode }) {
  const { collector, entries } = useCollector();
  const bar = usePageBar();
  useLayoutEffect(() => {
    if (entries.length === 0) return;
    return bar?.setActions(
      entries.map((entry) => ({
        entry,
        press: () => collector.press(entry),
      })),
    );
  }, [collector, entries, bar]);
  if (!drawn(children)) return null;
  return (
    <BarContext.Provider value={bar === null ? null : collector}>
      <Content row={false} textual={false} lines={undefined} divided={false}>
        {children}
      </Content>
    </BarContext.Provider>
  );
}

export function SettingsPageLoading({
  children,
}: {
  readonly children?: string;
  readonly testId?: string;
}) {
  const section = useContext(SettingsSectionContext);
  const { colors } = usePalette();
  const label =
    children ??
    `Loading ${SETTINGS_SECTIONS.find(({ id }) => id === section)?.label.toLowerCase() ?? "settings"}…`;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      style={styles.loading}
    >
      <ActivityIndicator color={colors.muted} />
      <Text style={{ color: colors.muted, fontSize: 15 }}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  card: { borderRadius: 22, borderCurve: "continuous", overflow: "hidden" },
  row: {
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
    rowGap: 10,
  },
  stacked: { gap: 10 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: "55%", gap: 3 },
  name: { flexDirection: "row", alignItems: "center", gap: 6 },
  control: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    maxWidth: "100%",
    marginLeft: "auto",
    gap: 8,
  },
  loading: { alignItems: "center", gap: 12, paddingVertical: 60 },
});
