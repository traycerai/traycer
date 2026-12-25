import { memo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import {
  findReasoningLabel,
  findReasoningOptionsForModel,
  modelDisplayLabel,
  selectedServiceTierOption,
} from "@/components/home/data/landing-options";
import {
  chatMaxModeContextForToolbar,
  maxModeListedFor,
} from "@/components/home/data/model-max-mode";
import { modelPickerLabel } from "@/components/home/pickers/harness-model-picker-presentation";
import {
  profileDisplayLabel,
  profileDropdownShown,
  removedProfilesForProvider,
  resolvePickerProfilePin,
} from "@/components/providers/provider-profile-model";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import { useAppearance } from "../../appearance";
import { AppText, haptic, Symbol } from "../../parts";
import { Sheet } from "../../shell/sheet";
import { ModelSheet } from "./ModelSheet";
import {
  permissionLabel,
  permissionSymbols,
  PermissionSheet,
} from "./PermissionSheet";
import { ProviderMark } from "./ProviderMark";
import { useProviders, type Run } from "./run";

/** The permission button and the model button of a message field. */
export const RunControls = memo(function RunControls({
  run,
  disabled,
  turnActive,
  onSheet,
}: {
  run: Run;
  disabled: boolean;
  turnActive: boolean;
  /** A sheet opened or closed. The field stays open under it. */
  onSheet: (open: boolean) => void;
}) {
  const [sheet, setSheet] = useState<"model" | "permission" | null>(null);
  function open(next: typeof sheet) {
    setSheet(next);
    onSheet(next !== null);
  }
  return (
    <View style={styles.controls}>
      <PermissionButton
        run={run}
        disabled={disabled}
        onPress={() => open("permission")}
      />
      <ModelButton
        run={run}
        disabled={disabled}
        onPress={() => open("model")}
      />
      {sheet === "model" && (
        <Sheet title="Model" detents={[0.65, 1]} onClose={() => open(null)}>
          <ModelSheet run={run} disabled={disabled} footer={null} />
        </Sheet>
      )}
      {sheet === "permission" && (
        <Sheet title="Permissions" detents="fit" onClose={() => open(null)}>
          <PermissionSheet
            run={run}
            turnActive={turnActive}
            close={() => open(null)}
          />
        </Sheet>
      )}
    </View>
  );
});

function PermissionButton({
  run,
  disabled,
  onPress,
}: {
  run: Run;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const permission = useStore(run.store, (state) => state.permission);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Permissions, ${permissionLabel(permission)}`}
      disabled={disabled}
      hitSlop={{ top: 5, bottom: 5 }}
      onPress={() => {
        haptic("selection");
        onPress();
      }}
      style={({ pressed }) => [
        styles.permission,
        (pressed || disabled) && styles.dim,
      ]}
    >
      <Symbol
        name={permissionSymbols[permission]}
        size={17}
        weight="medium"
        color={colors.muted}
      />
    </Pressable>
  );
}

function ModelButton({
  run,
  disabled,
  onPress,
}: {
  run: Run;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const { store } = run;
  const pending = useStore(run.scope, (scope) => scope.pending);
  const selection = useStore(store, (state) => state.selection);
  const model = useStore(store, (state) => state.selectedModel);
  const reasoning = useStore(store, (state) => state.reasoning);
  const tier = useStore(store, (state) => state.serviceTier);
  const ultracode = useStore(store, (state) => state.ultracode);
  const loading = useStore(
    store,
    (state) =>
      state.catalog.harnesses === undefined ||
      (!state.catalog.modelsLoaded && !state.catalog.modelsFailed),
  );
  const account = useAccount(run);
  const name = modelPickerLabel(
    selection,
    model === null
      ? selection.modelSlug || "Select model"
      : modelDisplayLabel(model),
  );
  const effort =
    reasoning && model !== null
      ? findReasoningLabel(reasoning, findReasoningOptionsForModel(model))
      : null;
  const speed = selectedServiceTierOption(tier, model)?.label ?? null;
  const marks = [
    ultracode ? "Ultracode" : null,
    maxModeListedFor(model, chatMaxModeContextForToolbar(reasoning, tier))
      ? "Max Mode"
      : null,
  ].filter((mark) => mark !== null);
  const unknown = pending || (loading && selection.modelSlug.length === 0);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        "Model",
        unknown ? "loading" : name,
        effort,
        speed,
        ...marks,
        account?.label,
      ]
        .filter(Boolean)
        .join(", ")}
      disabled={disabled || pending}
      hitSlop={{ top: 5, bottom: 5 }}
      onPress={() => {
        haptic("selection");
        onPress();
      }}
      style={({ pressed }) => [
        styles.model,
        { backgroundColor: colors.fill },
        (pressed || disabled) && styles.dim,
      ]}
    >
      {unknown ? (
        <ActivityIndicator size="small" color={colors.muted} />
      ) : (
        <>
          <View>
            <ProviderMark id={selection.harnessId} size={16} />
            {account?.color && (
              <View
                style={[styles.account, { backgroundColor: account.color }]}
              />
            )}
          </View>
          {speed !== null && (
            <Symbol name="bolt.fill" size={11} color={colors.notice} />
          )}
          <AppText
            kind="footnote"
            weight="600"
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            style={styles.name}
          >
            {name}
            {[effort, ...marks]
              .filter((mark) => mark !== null)
              .map((mark) => (
                <AppText
                  key={mark}
                  kind="footnote"
                  tone="muted"
                  maxFontSizeMultiplier={1.3}
                >
                  {`  ${mark}`}
                </AppText>
              ))}
          </AppText>
          <Symbol
            name="chevron.down"
            size={9}
            weight="semibold"
            color={colors.muted}
          />
        </>
      )}
    </Pressable>
  );
}

/** The account a send uses, once the provider has more than its own sign-in. */
function useAccount(run: Run): { label: string; color: string | null } | null {
  const selection = useStore(run.store, (state) => state.selection);
  const list = useProviders(run);
  const providerId = guiHarnessIdToProviderId(selection.harnessId);
  const profiles = list?.providers.find(
    (state) => state.providerId === providerId,
  )?.profiles;
  const removed = removedProfilesForProvider(list, providerId);
  if (!profileDropdownShown(providerId, profiles, removed, selection.profileId))
    return null;
  const pin = resolvePickerProfilePin(
    profiles ?? [],
    removed,
    selection.profileId,
    null,
  );
  return pin.kind === "row"
    ? {
        label: profileDisplayLabel(pin.profile),
        color: pin.profile.accentColor,
      }
    : null;
}

const styles = StyleSheet.create({
  controls: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    gap: 2,
  },
  permission: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  model: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    gap: 6,
    minHeight: 32,
    minWidth: 60,
    borderRadius: 16,
    paddingHorizontal: 10,
    justifyContent: "center",
  },
  name: { flexShrink: 1 },
  account: {
    position: "absolute",
    right: -2,
    bottom: -2,
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  dim: { opacity: 0.45 },
});
