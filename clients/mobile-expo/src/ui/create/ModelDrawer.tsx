import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { LinearGradient } from "expo-linear-gradient";
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SvgXml } from "react-native-svg";
import providerMarks from "../../assets/provider-marks.json";
import { SafeAreaView } from "react-native-safe-area-context";
import { common, useAppearance } from "../appearance";
import { Control, Glyph, selection } from "../chat/Chrome";
import { providerTabs, type Provider } from "./catalog";

// Static SVGs from gui-app’s PROVIDER_ICON_CONFIG, including the LobeHub marks.
// Keep the web icon components out of the native bundle.
const logos = new Map(Object.entries(providerMarks));

type Model = Provider["models"][number];
interface PickerProps {
  providers: readonly Provider[] | null;
  settings: ChatRunSettings | null;
  failed: boolean;
  disabled: boolean;
  reload: () => void;
  close: () => void;
  onChange: (settings: ChatRunSettings) => void;
  pick: (provider: Provider, model: Model) => void;
}

const ios = Platform.OS === "ios";
export function ModelDrawer({
  visible,
  onDismiss,
  ...props
}: PickerProps & { visible: boolean; onDismiss: () => void }) {
  return (
    <Modal
      visible={visible}
      presentationStyle={ios ? "pageSheet" : "overFullScreen"}
      transparent={!ios}
      animationType="slide"
      allowSwipeDismissal
      onRequestClose={props.close}
      onDismiss={onDismiss}
    >
      <Picker {...props} />
    </Modal>
  );
}

function ProviderTabs({
  tabs,
  active,
  choose,
  background,
}: {
  tabs: readonly Provider[];
  active: string;
  choose: (id: string) => void;
  background: string;
}) {
  const { colors, dark } = useAppearance();
  const accent = dark ? "#85baff" : "#0864ca";
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const centers = useRef(new Map<string, number>());
  const [width, setWidth] = useState(0);
  const [extent, setExtent] = useState(0);
  const [offset, setOffset] = useState(0);
  const reveal = useCallback(
    (id: string) => {
      const center = centers.current.get(id);
      if (center == null || !width || !extent) return;
      strip.current?.scrollTo({
        x: Math.max(0, Math.min(extent - width, center - width / 2)),
        animated: false,
      });
    },
    [width, extent],
  );
  useEffect(() => {
    reveal(active);
  }, [active, reveal]);
  const fade = [background, background + "00"] as const;
  return (
    <View style={[styles.strip, { borderColor: colors.border }]}>
      <ScrollView
        horizontal
        ref={strip}
        contentContainerStyle={styles.tabs}
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onContentSizeChange={setExtent}
        onScroll={(event) => setOffset(event.nativeEvent.contentOffset.x)}
        scrollEventThrottle={32}
        bounces={false}
      >
        {tabs.map((provider) => {
          const selected = provider.id === active;
          const logo = logos.get(provider.id);
          return (
            <Pressable
              key={provider.id}
              accessibilityRole="tab"
              accessibilityLabel={provider.label}
              accessibilityState={{ selected }}
              onLayout={({ nativeEvent: { layout } }) => {
                centers.current.set(provider.id, layout.x + layout.width / 2);
                if (selected) reveal(provider.id);
              }}
              style={styles.tab}
              onPress={() => {
                if (!selected) selection();
                choose(provider.id);
              }}
            >
              {logo && (
                <View accessible={false} pointerEvents="none">
                  <SvgXml
                    xml={logo}
                    width={20}
                    height={20}
                    color={colors.text}
                  />
                </View>
              )}
              <Text
                style={[
                  styles.label,
                  { color: selected ? accent : colors.muted },
                ]}
              >
                {provider.label}
              </Text>
              {selected && (
                <View style={[styles.line, { backgroundColor: accent }]} />
              )}
            </Pressable>
          );
        })}
      </ScrollView>
      {offset > 1 && (
        <LinearGradient
          pointerEvents="none"
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          colors={fade}
          style={[styles.edge, { left: 0 }]}
        />
      )}
      {offset + width < extent - 1 && (
        <LinearGradient
          pointerEvents="none"
          start={{ x: 1, y: 0 }}
          end={{ x: 0, y: 0 }}
          colors={fade}
          style={[styles.edge, { right: 0 }]}
        />
      )}
    </View>
  );
}

function Options({
  title,
  options,
  selected,
  disabled,
  choose,
}: {
  title?: string;
  options: readonly {
    id: string;
    label: string;
    description?: string | null;
  }[];
  selected: string | null | undefined;
  disabled: boolean;
  choose: (id: string) => void;
}) {
  const { colors, dark } = useAppearance();
  if (!options.length) return null;
  return (
    <View style={styles.section}>
      {title && (
        <Text
          accessibilityRole="header"
          style={[styles.subtitle, { color: colors.muted }]}
        >
          {title}
        </Text>
      )}
      <View style={[styles.group, { backgroundColor: colors.card }]}>
        {options.map(({ id, label, description }, index) => (
          <Pressable
            key={id}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected === id, disabled }}
            disabled={disabled}
            onPress={() => {
              selection();
              choose(id);
            }}
            style={({ pressed }) => [
              { backgroundColor: pressed ? colors.selected : colors.card },
              disabled && common.pressed,
            ]}
          >
            <View
              style={[
                styles.row,
                { borderColor: colors.border },
                index > 0 && styles.divider,
              ]}
            >
              <View style={common.fill}>
                <Text style={[styles.option, { color: colors.text }]}>
                  {label}
                </Text>
                {!!description && (
                  <Text style={[styles.detail, { color: colors.muted }]}>
                    {description}
                  </Text>
                )}
              </View>
              {selected === id && (
                <Glyph
                  name="checkmark"
                  fallback="check"
                  color={dark ? "#85baff" : "#0864ca"}
                  size={19}
                />
              )}
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function Picker({
  providers,
  settings,
  disabled,
  failed,
  reload,
  close,
  pick,
  onChange,
}: PickerProps) {
  const { colors, dark } = useAppearance();
  const [browsing, setBrowsing] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const { tabs, active } = providerTabs(
    providers ?? [],
    query,
    browsing,
    settings?.harnessId,
  );
  const current = active?.id === settings?.harnessId;
  const model = current
    ? active?.models.find((m) => m.slug === settings?.model)
    : null;
  const background = dark ? colors.background : colors.surface;
  const searching = !!query.trim();
  const supported = active?.supportedPermissionModes.some(
    (mode) => mode === "auto" || mode === "full_access",
  );
  return (
    <View style={[common.fill, !ios && styles.scrim]}>
      {!ios && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          onPress={close}
          style={StyleSheet.absoluteFill}
        />
      )}
      <SafeAreaView
        edges={["bottom", "left", "right"]}
        style={[
          common.fill,
          !ios && styles.android,
          { backgroundColor: background },
        ]}
      >
        <View style={[styles.grabber, { backgroundColor: colors.muted }]} />
        <View style={styles.header}>
          <Text
            accessibilityRole="header"
            style={[styles.title, { color: colors.text }]}
          >
            Model
          </Text>
          <View style={[styles.close, { backgroundColor: colors.card }]}>
            <Control label="Close" symbol="xmark" icon="x" press={close} />
          </View>
        </View>
        {active ? (
          <ProviderTabs
            tabs={tabs}
            active={active.id}
            background={background}
            choose={setBrowsing}
          />
        ) : (
          <View style={{ minHeight: 46 }} />
        )}
        <View
          style={[
            styles.search,
            { backgroundColor: dark ? colors.sent : colors.border },
          ]}
        >
          <Glyph
            name="magnifyingglass"
            fallback="search"
            size={17}
            color={colors.muted}
          />
          <TextInput
            accessibilityLabel="Search all models"
            placeholder="Search all models"
            placeholderTextColor={colors.muted}
            value={query}
            onChangeText={setQuery}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            clearButtonMode="while-editing"
            style={[styles.input, { color: colors.text }]}
          />
          {!ios && !!query && (
            <Control
              label="Clear search"
              symbol="xmark"
              icon="x"
              press={() => setQuery("")}
            />
          )}
        </View>
        <ScrollView
          key={active?.id}
          style={common.fill}
          contentContainerStyle={styles.list}
          automaticallyAdjustKeyboardInsets
          keyboardDismissMode={ios ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
        >
          {!providers ? (
            <ActivityIndicator
              accessibilityLabel="Loading models"
              color={colors.muted}
            />
          ) : active?.models.length ? (
            <>
              <Options
                options={active.models.map((m) => ({
                  id: m.slug,
                  label: m.label || m.slug,
                }))}
                disabled={disabled || !supported}
                selected={current ? settings?.model : null}
                choose={(slug) => {
                  const option = active.models.find((m) => m.slug === slug);
                  if (option) pick(active, option);
                }}
              />
              {!supported && (
                <Text style={[styles.note, { color: colors.muted }]}>
                  No supported permission mode for this provider.
                </Text>
              )}
              {settings && model && !searching && (
                <>
                  <Options
                    title="Reasoning"
                    options={model.supportedReasoningEfforts}
                    selected={settings.reasoningEffort}
                    disabled={disabled}
                    choose={(id) =>
                      onChange({ ...settings, reasoningEffort: id })
                    }
                  />
                  <Options
                    title="Speed"
                    options={model.supportedServiceTiers}
                    selected={settings.serviceTier}
                    disabled={disabled}
                    choose={(id) => onChange({ ...settings, serviceTier: id })}
                  />
                </>
              )}
            </>
          ) : (
            <View style={styles.empty}>
              <Text style={[styles.note, { color: colors.muted }]}>
                {failed
                  ? "Couldn’t load models."
                  : searching && providers.length
                    ? "No models found."
                    : (active?.error ?? "No models available.")}
              </Text>
              {(!searching || !providers.length) && (
                <Pressable
                  accessibilityRole="button"
                  onPress={reload}
                  style={styles.retry}
                >
                  <Text style={[styles.label, { color: colors.text }]}>
                    Refresh models
                  </Text>
                </Pressable>
              )}
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}
const styles = StyleSheet.create({
  scrim: {
    backgroundColor: "#0007",
    justifyContent: "flex-end",
    paddingTop: "12%",
  },
  android: { borderTopLeftRadius: 28, borderTopRightRadius: 28 },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 5,
    borderRadius: 3,
    opacity: 0.42,
    marginTop: 8,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 22,
    paddingRight: 16,
    paddingTop: 6,
    paddingBottom: 4,
  },
  close: { borderRadius: 22 },
  title: { fontSize: 25, fontWeight: "700", letterSpacing: -0.55 },
  strip: { borderBottomWidth: StyleSheet.hairlineWidth },
  tabs: { paddingHorizontal: 10, flexGrow: 1 },
  tab: {
    flexGrow: 1,
    flexDirection: "row",
    gap: 7,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    minHeight: 46,
    paddingVertical: 12,
  },
  label: { fontSize: 16, fontWeight: "600" },
  line: {
    position: "absolute",
    bottom: 0,
    left: 10,
    right: 10,
    height: 3,
    borderRadius: 2,
  },
  edge: { position: "absolute", top: 0, bottom: 0, width: 26 },
  search: {
    marginHorizontal: 16,
    marginTop: 16,
    marginBottom: 4,
    borderRadius: 14,
    flexDirection: "row",
    gap: 7,
    paddingHorizontal: 12,
    alignItems: "center",
  },
  input: { flex: 1, minHeight: 42, fontSize: 17, paddingVertical: 8 },
  list: { paddingHorizontal: 16, paddingTop: 12, gap: 24, paddingBottom: 28 },
  section: { gap: 9 },
  subtitle: { fontSize: 15, fontWeight: "500", marginLeft: 14 },
  group: { borderRadius: 18, overflow: "hidden" },
  row: {
    marginLeft: 16,
    paddingRight: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 13,
    minHeight: 52,
  },
  divider: { borderTopWidth: StyleSheet.hairlineWidth },
  option: { fontSize: 17, letterSpacing: -0.25 },
  detail: { fontSize: 14, marginTop: 4 },
  note: { fontSize: 16, textAlign: "center" },
  empty: { alignItems: "center", gap: 8, paddingTop: 24 },
  retry: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16 },
});
