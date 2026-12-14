import Feather from "@expo/vector-icons/Feather";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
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
import { Field, Row, Section, Sheet } from "./sheet";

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
  chat,
  computer,
  settings,
  onChange,
  disabled,
  directory,
}: {
  chat?: boolean;
  computer: ComputerClient;
  settings: ChatRunSettings | null;
  onChange: (settings: ChatRunSettings) => void;
  disabled: boolean;
  directory?: string | null;
}) {
  const { colors } = useAppearance();
  const [sheet, setSheet] = useState<"models" | "permissions" | null>(null);
  const [query, setQuery] = useState("");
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
  const close = () => {
    setSheet(null);
    setQuery("");
  };
  const label = model?.label || settings?.model || "Select model";
  const filter = query.trim().toLowerCase();
  function pick(next: Provider, option: Provider["models"][number]) {
    if (disabled) return;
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
  const filtered = providers?.map((p) => ({
    ...p,
    models: p.models.filter((m) =>
      [p.label, m.label, m.slug].join(" ").toLowerCase().includes(filter),
    ),
  }));
  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        accessibilityLabel={
          permission ? `Permissions: ${permission.label}` : "Permissions"
        }
        onPress={() => setSheet(settings ? "permissions" : "models")}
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
        onPress={() => setSheet("models")}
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
      {sheet === "models" && (
        <Sheet title="Model" close={close}>
          <Field label="Search models" value={query} onChange={setQuery} />
          {!providers && <ActivityIndicator color={colors.muted} />}
          {filtered?.map((p) =>
            filter && !p.models.length ? null : (
              <View key={p.id}>
                <Section>{p.label}</Section>
                {p.models.length === 0 && (
                  <Text
                    style={{
                      color: colors.muted,
                      fontSize: 14,
                      paddingHorizontal: 12,
                    }}
                  >
                    {p.error ?? "No models available."}
                  </Text>
                )}
                {p.models.map((m) => (
                  <Row
                    key={m.slug}
                    label={m.label || m.slug}
                    selected={
                      p.id === provider?.id && m.slug === settings?.model
                    }
                    disabled={
                      disabled ||
                      !p.supportedPermissionModes.some(
                        (mode) => mode === "auto" || mode === "full_access",
                      )
                    }
                    onPress={() => pick(p, m)}
                  />
                ))}
              </View>
            ),
          )}
          {providers &&
            (failed ||
              !providers.length ||
              providers.some((p) => p.error !== null)) && (
              <Row
                label={
                  failed ? "Couldn’t load models. Try again" : "Refresh models"
                }
                icon="refresh-cw"
                onPress={() => setReload((n) => n + 1)}
              />
            )}
          {!!filter && filtered?.every((p) => !p.models.length) && (
            <Section>No models found</Section>
          )}
          {!filter && settings && model && (
            <>
              {model.supportedReasoningEfforts.length > 0 && (
                <Section>Reasoning</Section>
              )}
              {model.supportedReasoningEfforts.map((level) => (
                <Row
                  key={level.id}
                  label={level.label}
                  selected={settings.reasoningEffort === level.id}
                  disabled={disabled}
                  onPress={() =>
                    onChange({ ...settings, reasoningEffort: level.id })
                  }
                />
              ))}
              {model.supportedServiceTiers.length > 0 && (
                <Section>Speed</Section>
              )}
              {model.supportedServiceTiers.map((tier) => (
                <Row
                  key={tier.id}
                  label={tier.label}
                  detail={tier.description}
                  selected={settings.serviceTier === tier.id}
                  disabled={disabled}
                  onPress={() =>
                    onChange({ ...settings, serviceTier: tier.id })
                  }
                />
              ))}
            </>
          )}
        </Sheet>
      )}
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
