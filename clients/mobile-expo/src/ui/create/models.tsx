import Feather from "@expo/vector-icons/Feather";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  type ComponentRef,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  type TextInput,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { ComputerClient } from "../../client";
import { common, useAppearance } from "../appearance";
import {
  catalog,
  initialSettings,
  selectModel,
  type Provider,
} from "./catalog";
import { Glyph } from "../chat/Chrome";
import { ModelDrawer } from "./ModelDrawer";
import { Row, Section, Sheet } from "./sheet";

const permissions = [
  {
    mode: "full_access",
    label: "Full access",
    icon: "shield-off",
    detail: "Runs everything. Nothing asks.",
  },
  {
    mode: "auto",
    label: "Auto",
    icon: "shield",
    detail: "A judge approves routine commands and asks you about risky ones.",
  },
] as const;

export function ModelControls({
  input,
  onDrawer,
  chat,
  computer,
  settings,
  onChange,
  disabled,
  directory,
}: {
  input: RefObject<ComponentRef<typeof TextInput> | null>;
  onDrawer?: (open: boolean) => void;
  chat?: boolean;
  computer: ComputerClient;
  settings: ChatRunSettings | null;
  onChange: (settings: ChatRunSettings) => void;
  disabled: boolean;
  directory?: string | null;
}) {
  const { colors } = useAppearance();
  const [sheet, setSheet] = useState<"models" | "permissions" | null>(null);
  const returnFocus = useRef(false);
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    providers: Provider[];
    failed: boolean;
  } | null>(null);
  const seeded = useRef(false);
  const profileId = settings?.profileId ?? null;
  const profileHarness = profileId ? settings?.harnessId : null;
  const key = JSON.stringify([
    computer.remote?.hostId,
    computer.remote?.userId,
    directory,
    profileId,
    profileHarness,
    reload,
  ]);
  const providers = result?.key === key ? result.providers : null;
  const failed = result?.key === key && result.failed;
  useEffect(() => {
    let current = true;
    void catalog(
      computer.remote,
      directory ?? null,
      profileId && profileHarness
        ? { profileId, harnessId: profileHarness }
        : null,
    ).then(
      (data) => {
        if (current) setResult({ key, providers: data, failed: false });
      },
      () => {
        if (current) setResult({ key, providers: [], failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [computer, directory, profileId, profileHarness, key]);
  useEffect(() => {
    if (settings !== null) seeded.current = true;
    if (!providers || disabled || seeded.current) return;
    const initial = initialSettings(providers);
    if (initial) {
      seeded.current = true;
      onChange(initial);
    }
  }, [providers, disabled, settings, onChange]);
  const provider = providers?.find((p) => p.id === settings?.harnessId);
  const model = provider?.models.find((m) => m.slug === settings?.model);
  const permission = permissions.find(
    (p) => p.mode === settings?.permissionMode,
  );
  function openModels() {
    returnFocus.current = input.current?.isFocused() ?? false;
    onDrawer?.(true);
    input.current?.blur();
    setSheet("models");
  }
  function restoreFocus() {
    onDrawer?.(false);
    if (returnFocus.current) input.current?.focus();
    returnFocus.current = false;
  }
  function close() {
    setSheet(null);
    if (Platform.OS !== "ios") requestAnimationFrame(restoreFocus);
  }
  const label = model?.label || settings?.model || "Select model";
  function pick(next: Provider, option: Provider["models"][number]) {
    if (disabled) return;
    if (settings?.harnessId === next.id && settings.model === option.slug) {
      close();
      return;
    }
    const full = next.supportedPermissionModes.includes("full_access");
    const auto = next.supportedPermissionModes.includes("auto");
    if (!auto && !full) return;
    if (!auto && settings?.permissionMode !== "full_access") {
      Alert.alert("Use Full access?", "Runs everything. Nothing asks.", [
        { text: "Cancel", style: "cancel" },
        {
          text: "Use Full access",
          onPress: () => {
            onChange(selectModel(next, option, "full_access", settings));
            close();
          },
        },
      ]);
      return;
    }
    const mode =
      full && settings?.permissionMode === "full_access"
        ? "full_access"
        : "auto";
    onChange(selectModel(next, option, mode, settings));
    close();
  }
  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        accessibilityLabel={
          permission ? `Permissions: ${permission.label}` : "Permissions"
        }
        onPress={settings ? () => setSheet("permissions") : openModels}
        hitSlop={{ top: 6, bottom: 6 }}
        style={({ pressed }) => [
          styles.pill,
          { width: 32, borderColor: colors.border },
          (pressed || disabled) && common.pressed,
        ]}
      >
        {chat ? (
          <Glyph
            name={permission?.icon === "shield-off" ? "shield.slash" : "shield"}
            fallback={permission?.icon ?? "shield"}
            size={16}
            color={colors.muted}
          />
        ) : (
          <Feather
            name={permission?.icon ?? "shield"}
            size={16}
            color={colors.text}
          />
        )}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Model: ${label}`}
        disabled={disabled}
        onPress={openModels}
        hitSlop={{ top: 6, bottom: 6 }}
        style={({ pressed }) => [
          styles.pill,
          styles.model,
          { borderColor: colors.border },
          (pressed || disabled) && common.pressed,
        ]}
      >
        {!providers && !settings ? (
          <ActivityIndicator color={colors.muted} size="small" />
        ) : (
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              color: chat ? colors.muted : colors.text,
              fontFamily: chat ? undefined : "Figtree_500Medium",
              fontSize: chat ? 13 : 12,
            }}
          >
            {label}
          </Text>
        )}
        {chat ? (
          <Glyph
            name="chevron.down"
            fallback="chevron-down"
            size={10}
            color={colors.muted}
          />
        ) : (
          <Feather name="chevron-down" size={14} color={colors.muted} />
        )}
      </Pressable>
      {sheet === "permissions" && settings && (
        <Sheet title="Permissions" close={close}>
          <Section>Permissions</Section>
          {permissions.map((item) => {
            const supported = provider?.supportedPermissionModes.includes(
              item.mode,
            );
            return (
              <Row
                key={item.mode}
                label={item.label}
                icon={item.icon}
                selected={settings.permissionMode === item.mode}
                detail={
                  !supported && provider
                    ? `Unavailable for ${provider.label}.`
                    : item.detail
                }
                disabled={disabled || !supported}
                onPress={() => {
                  onChange({ ...settings, permissionMode: item.mode });
                  close();
                }}
              />
            );
          })}
        </Sheet>
      )}
      <ModelDrawer
        visible={sheet === "models"}
        close={close}
        onDismiss={restoreFocus}
        providers={providers}
        failed={failed}
        reload={() => setReload((n) => n + 1)}
        settings={settings}
        disabled={disabled}
        pick={pick}
        onChange={onChange}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
  },
  pill: {
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    borderRadius: 18,
    borderWidth: 0,
    gap: 4,
  },
  model: { paddingHorizontal: 5, flexShrink: 1 },
});
