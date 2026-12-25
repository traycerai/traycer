import { useQuery } from "@tanstack/react-query";
import type { SFSymbol } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import {
  AUTO_JUDGE_UNAVAILABLE_DESCRIPTION,
  AUTO_MID_TURN_NOTICE,
  autoModeOfferableHere,
  catalogSupportedPermissionModes,
  composerOffersPermissionMode,
  findPermissionLabel,
  PERMISSION_PICKER_OPTIONS,
  unsupportedPermissionModeCopy,
  type PermissionMode,
} from "@/components/home/data/landing-options";
import {
  REMOVED_PERMISSION_MODES_NOTICE,
  useRemovedPermissionModesNotice,
} from "@/components/home/pickers/use-removed-permission-modes-notice";
import {
  autoJudgeTarget,
  providerRunsItsOwnJudge,
} from "@/lib/auto-mode/auto-judge-billing";
import { queryClient } from "@/lib/query-client";
import { AppText, Group, haptic, PrimaryButton, Row } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { judgeQuery } from "./catalog";
import { useProviders, type Run } from "./run";

export const permissionSymbols: Readonly<Record<PermissionMode, SFSymbol>> = {
  full_access: "lock.open",
  auto: "checkmark.shield",
  auto_accept_edits: "pencil.line",
  supervised: "hand.raised",
};

/** What an agent may do without asking. */
export function PermissionSheet({
  run,
  turnActive,
  close,
}: {
  run: Run;
  turnActive: boolean;
  close: () => void;
}) {
  const go = useNavigator();
  const { store } = run;
  const remote = useStore(run.scope, (scope) => scope.remote);
  const value = useStore(store, (state) => state.permission);
  const supported = useStore(store, (state) => state.supportedPermissionModes);
  const harnessLabel = useStore(store, (state) => state.harnessLabel);
  const selection = useStore(store, (state) => state.selection);
  const harnesses = useStore(store, (state) => state.catalog.harnesses);
  const line = useStore(
    store,
    (state) => state.catalog.chatLineCarriesAutoMode,
  );
  const providers = useProviders(run)?.providers;
  const judge = useQuery(judgeQuery(remote), queryClient).data;
  const hostKnowsAuto =
    remote === null
      ? null
      : autoModeOfferableHere(
          remote.unaryVersion("agent.gui.listHarnesses"),
          line,
        );
  const noJudge =
    judge !== undefined &&
    !providerRunsItsOwnJudge({
      harnessId: selection.harnessId,
      providers,
      harnesses,
    }) &&
    autoJudgeTarget({
      selection: judge.selection,
      effective: judge.effective,
      blocked: judge.blocked,
      runHarnessId: selection.harnessId,
      runModelSlug: selection.modelSlug,
      runJudgeDefaultModel:
        harnesses?.find((row) => row.id === selection.harnessId)
          ?.judgeDefaultModel ?? null,
    }).kind === "none";
  const dismissNotice = useRemovedPermissionModesNotice({
    enabled: hostKnowsAuto !== false,
    currentMode: useStore(store, (state) => state.values.permission),
  });
  return (
    <View>
      {dismissNotice !== null && (
        <View style={styles.notice}>
          <AppText kind="footnote" tone="muted">
            {REMOVED_PERMISSION_MODES_NOTICE}
          </AppText>
          <PrimaryButton
            label="Got it"
            kind="secondary"
            onPress={dismissNotice}
          />
        </View>
      )}
      <Group>
        {PERMISSION_PICKER_OPTIONS.map((option) => {
          const offered = composerOffersPermissionMode(
            supported,
            option.id,
            hostKnowsAuto,
          );
          const auto = option.id === "auto";
          const description = !offered
            ? unsupportedPermissionModeCopy({
                mode: option.id,
                harnessLabel,
                catalogSupportedModes:
                  catalogSupportedPermissionModes(harnesses),
                hostKnowsAutoMode: hostKnowsAuto,
              })
            : auto && noJudge
              ? AUTO_JUDGE_UNAVAILABLE_DESCRIPTION
              : option.description;
          return (
            <Row
              key={option.id}
              symbol={permissionSymbols[option.id]}
              title={option.label}
              subtitle={
                auto && offered && turnActive && value !== "auto"
                  ? `${description}\n${AUTO_MID_TURN_NOTICE}`
                  : description
              }
              trailing={
                option.id === value ? (
                  "check"
                ) : auto ? (
                  <AppText kind="caption" tone="muted">
                    Experimental
                  </AppText>
                ) : undefined
              }
              disabled={!offered}
              onPress={() => {
                haptic("selection");
                store.getState().setPermission(option.id);
                close();
              }}
            />
          );
        })}
      </Group>
      <Group>
        <Row
          title="Permission settings"
          symbol="gearshape"
          trailing="chevron"
          onPress={() => {
            close();
            go.openSettings("permissions");
          }}
        />
      </Group>
    </View>
  );
}

export function permissionLabel(mode: PermissionMode): string {
  return mode === "auto"
    ? `${findPermissionLabel(mode)}, experimental`
    : findPermissionLabel(mode);
}

const styles = StyleSheet.create({
  notice: { gap: 10, paddingHorizontal: 20, paddingTop: 4, paddingBottom: 8 },
});
