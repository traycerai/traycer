import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import {
  listOffersSignIns,
  profileCommitId,
  profileDisplayLabel,
  profilePickerSection,
  profilePickerSections,
  profileRowStatusSuffix,
  profileSignInWithheld,
  profileTerminalAccountLine,
  removedProfilesForProvider,
  resolvePickerProfilePin,
} from "@/components/providers/provider-profile-model";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import type { ProfileUsageProjection } from "@/lib/rate-limits/profile-usage-projection";
import { useSampledNow } from "@/lib/relative-time";
import { useAppearance } from "../../appearance";
import { Group, haptic, IconButton, Row, Symbol } from "../../parts";
import { useNavigator, useStage } from "../../shell/navigator";
import { openProviderSettings } from "./problems";
import type { Run } from "./run";
import { useAccountUsage, windowWords } from "./usage";
import { usePicker } from "./use-picker";

const sections = [null, ...profilePickerSections] as const;

/** One provider's accounts. Choosing one keeps the model and effort. */
export function AccountPage({
  run,
  harnessId,
  draft,
}: {
  run: Run;
  harnessId: GuiHarnessId;
  draft: boolean;
}) {
  const { colors } = useAppearance();
  const go = useNavigator();
  const { computer } = useStage();
  const remote = useStore(run.scope, (scope) => scope.remote);
  const picker = usePicker(run, draft);
  const tab = picker.tabs.find((entry) => entry.harness.id === harnessId);
  const list = picker.providers;
  const providerId = guiHarnessIdToProviderId(harnessId);
  const provider =
    list?.providers.find((entry) => entry.providerId === providerId) ?? null;
  const profiles = provider?.profiles ?? [];
  const usage = useAccountUsage(remote, provider);
  const now = useSampledNow();
  const [refreshing, setRefreshing] = useState(false);
  const pin = resolvePickerProfilePin(
    profiles,
    removedProfilesForProvider(list, providerId),
    picker.accountOf(harnessId),
    null,
  );
  const chosen = pin.kind === "row" ? pin.profile.profileId : null;
  const offersSignIns = listOffersSignIns(list);
  const settings = (profileId: string | null, signIn: boolean) =>
    openProviderSettings(go, {
      hostId: remote?.hostId ?? null,
      harnessId,
      profileId,
      tab: "usage",
      signIn,
    });
  const row = (profile: ProviderProfile) => {
    const id = profileCommitId(profile);
    const section = profilePickerSection(profile);
    const usable = section === null || section === "At limit";
    const used = profile.enabled && usable ? usage.of(profile) : null;
    const window = used?.compactWindow ?? null;
    const details = [
      profileRowStatusSuffix(profile, offersSignIns),
      window !== null
        ? windowWords(window, now)
        : section === null && profile.rateLimitStatus === "near_limit"
          ? "Running low"
          : null,
      profileTerminalAccountLine(profile, computer.name),
    ].filter((detail) => detail !== null);
    return (
      <Row
        key={profile.profileId}
        title={profileDisplayLabel(profile)}
        subtitle={details.join(" · ") || undefined}
        leading={
          <View
            style={[
              styles.dot,
              { backgroundColor: profile.accentColor ?? colors.muted },
            ]}
          />
        }
        disabled={!usable && section !== "Needs sign-in"}
        trailing={
          section === "Needs sign-in" && !profileSignInWithheld(profile) ? (
            <IconButton
              label="Sign in"
              tone="accent"
              onPress={() => settings(id, true)}
            />
          ) : (
            <>
              {used !== null && <Meter usage={used} />}
              <View style={styles.check}>
                {profile.profileId === chosen && (
                  <Symbol
                    name="checkmark"
                    size={16}
                    weight="semibold"
                    color={colors.accent}
                  />
                )}
              </View>
            </>
          )
        }
        onPress={() => {
          haptic("selection");
          picker.pickAccount(harnessId, id);
          go.back();
        }}
      />
    );
  };
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: colors.sheet }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void usage.refresh().finally(() => setRefreshing(false));
          }}
        />
      }
    >
      {sections.map((section) => {
        const shown = profiles.filter(
          (profile) => profilePickerSection(profile) === section,
        );
        return (
          shown.length > 0 && (
            <Group
              key={section ?? "usable"}
              title={section ?? tab?.harness.label}
            >
              {shown.map(row)}
            </Group>
          )
        );
      })}
      <Group>
        <Row
          title="Add a profile"
          symbol="plus"
          onPress={() => settings(null, false)}
        />
        <Row
          title="Manage profiles"
          symbol="gearshape"
          trailing="chevron"
          onPress={() => settings(picker.accountOf(harnessId), false)}
        />
      </Group>
    </ScrollView>
  );
}

const tones = {
  healthy: "accent",
  running_low: "notice",
  limited: "error",
  unknown: "muted",
} as const;

/** The limit closest to running out. Empty while nothing is known. */
function Meter({ usage }: { usage: ProfileUsageProjection }) {
  const { colors } = useAppearance();
  const used = usage.compactWindow?.window.usedPercent ?? 0;
  return (
    <View
      style={[
        styles.meter,
        { backgroundColor: colors.fill },
        (usage.kind === "stale" || usage.kind === "unavailable") && styles.old,
      ]}
    >
      <View
        style={{
          height: "100%",
          width: `${Math.min(100, Math.max(0, used))}%`,
          backgroundColor: colors[tones[usage.severity]],
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  meter: { width: 52, height: 4, borderRadius: 2, overflow: "hidden" },
  old: { opacity: 0.5 },
  check: { width: 20 },
  dot: { width: 11, height: 11, borderRadius: 6 },
});
