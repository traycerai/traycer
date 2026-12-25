import { useMemo } from "react";
import type { SFSymbol } from "expo-symbols";
import { Alert, Linking, Pressable, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import { providerSetUp } from "@/components/onboarding/set-up-personal";
import type { SettingsRowDefinition } from "@/lib/settings-search/settings-definitions";
import type { ComputerClient } from "../../../client";
import { useAppearance } from "../../appearance";
import { cloudCall } from "../cloud";
import {
  Page,
  Pending,
  rpc,
  Symbol,
  useGrouped,
  useReading,
} from "../controls";
import type { Environments } from "../environments";
import { useSettings } from "../frame";

export type GuideStep = "provider" | "task" | "secret" | "install";

/** Steps this person can be judged on; an unanswered one is left out. */
export interface Guide {
  readonly steps:
    | readonly {
        readonly id: GuideStep;
        readonly done: boolean;
      }[]
    | null;
  readonly failed: boolean;
  readonly refresh: () => Promise<void>;
}

const steps: Readonly<
  Record<
    GuideStep,
    {
      readonly row: SettingsRowDefinition;
      readonly symbol: SFSymbol;
      readonly action: string;
    }
  >
> = {
  provider: {
    row: GETTING_STARTED.definitions.provider,
    symbol: "key",
    action: "Open Providers",
  },
  task: {
    row: GETTING_STARTED.definitions.task,
    symbol: "square.and.pencil",
    action: "Start a task",
  },
  secret: {
    row: GETTING_STARTED.definitions.secret,
    symbol: "lock",
    action: "Open Secrets",
  },
  install: {
    row: GETTING_STARTED.definitions.install,
    symbol: "arrow.down.circle",
    action: "Download",
  },
};

export function useGuide(
  computer: ComputerClient,
  environments: Environments,
): Guide {
  const { remote, accountReads } = computer;
  const { bound, list } = environments;
  const personal = list.find((row) => row.kind === "personal") ?? null;
  const ready = environments.state === "ready";
  const reading = useReading(
    ["guide", bound?.id, personal?.id].join("/"),
    ready
      ? async () => {
          const unanswered = () => null;
          const [provider, task, secret, install] = await Promise.all([
            remote === null
              ? true
              : rpc(remote, "providers.list", { native: null }).then(
                  ({ providers }) => providerSetUp(providers),
                  unanswered,
                ),
            computer.tasks().then((tasks) => tasks.length > 0, unanswered),
            accountReads === undefined ||
            bound === null ||
            bound.kind === "local"
              ? false
              : cloudCall(
                  { account: accountReads, remote },
                  "environment.secrets.list",
                  { environmentId: bound.id },
                ).then(
                  ({ secrets }) => secrets.some((row) => !row.revoked),
                  unanswered,
                ),
            remote === null || personal === null
              ? false
              : rpc(remote, "environment.host.list", {
                  environmentId: personal.id,
                }).then(
                  ({ hosts }) =>
                    hosts.filter(({ kind }) => kind === "personal").length >= 2,
                  unanswered,
                ),
          ]);
          return { provider, task, secret, install };
        }
      : null,
  );
  const { data: facts, refresh } = reading;
  const { state, retry } = environments;
  const failed = reading.failed || state === "failed";
  return useMemo(
    () => ({
      steps:
        facts === null
          ? null
          : (["provider", "task", "secret", "install"] as const).flatMap(
              (id) => {
                const done = facts[id];
                return done === null ? [] : [{ id, done }];
              },
            ),
      failed,
      refresh: async () => {
        if (state === "failed") retry();
        await refresh();
      },
    }),
    [facts, failed, state, retry, refresh],
  );
}

export function guideComplete({ steps: known }: Guide): boolean {
  return known !== null && known.length > 0 && known.every((step) => step.done);
}

/** How much of the guide is done, as a ring. */
export function GuideProgress({ guide }: { guide: Guide }) {
  const { colors } = useAppearance();
  if (guide.steps === null) return null;
  const total = guide.steps.length;
  const complete = guide.steps.filter((step) => step.done).length;
  const around = 2 * Math.PI * 8;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`${complete} of ${total} complete`}
      style={{ flexDirection: "row", alignItems: "center", gap: 7 }}
    >
      <Text style={{ color: colors.muted, fontSize: 17 }}>
        {complete}/{total}
      </Text>
      <Svg width={18} height={18} viewBox="0 0 20 20">
        <Circle
          cx={10}
          cy={10}
          r={8}
          fill="none"
          stroke={colors.border}
          strokeWidth={2.5}
        />
        <Circle
          cx={10}
          cy={10}
          r={8}
          fill="none"
          stroke={colors.text}
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeDasharray={`${(complete / Math.max(1, total)) * around} ${around}`}
          rotation={-90}
          origin="10, 10"
          opacity={complete === 0 ? 0 : 1}
        />
      </Svg>
    </View>
  );
}

export function GettingStarted({ guide }: { guide: Guide }) {
  const { colors, card } = useGrouped();
  const { open, startTask, environments } = useSettings();
  const act = (id: GuideStep) => {
    switch (id) {
      case "provider":
      case "secret":
        if (environments.bound) environments.select(environments.bound.id);
        open(id === "provider" ? "providers" : "secrets", null);
        return;
      case "task":
        startTask();
        return;
      case "install":
        Linking.openURL("https://traycer.ai/download").catch(() =>
          Alert.alert("Couldn’t open the download page."),
        );
    }
  };
  return (
    <Page refresh={guide.refresh}>
      {guide.steps === null ? (
        <Pending label="the first steps" reading={guide} />
      ) : (
        <>
          <Text style={{ color: colors.muted, fontSize: 15, paddingLeft: 16 }}>
            {guide.steps.filter((step) => step.done).length} of{" "}
            {guide.steps.length} complete
          </Text>
          {guide.steps.map(({ id, done }) => {
            const step = steps[id];
            const status = done ? "Complete" : "Not started";
            return (
              <Pressable
                key={id}
                accessibilityRole="button"
                accessibilityLabel={`${step.row.label}, ${status}`}
                onPress={() => act(id)}
                style={({ pressed }) => ({
                  padding: 18,
                  gap: 6,
                  borderRadius: 22,
                  borderCurve: "continuous",
                  backgroundColor: pressed ? colors.selected : card,
                })}
              >
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    paddingBottom: 8,
                  }}
                >
                  <Symbol name={step.symbol} size={22} color={colors.text} />
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    {done && (
                      <Symbol
                        name="checkmark.circle.fill"
                        size={15}
                        color={colors.success}
                      />
                    )}
                    <Text style={{ color: colors.muted, fontSize: 13 }}>
                      {status}
                    </Text>
                  </View>
                </View>
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 17,
                    fontWeight: "600",
                  }}
                >
                  {step.row.label}
                </Text>
                <Text style={{ color: colors.muted, fontSize: 15 }}>
                  {step.row.description}
                </Text>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingTop: 10,
                  }}
                >
                  <Text style={{ color: colors.text, fontSize: 15 }}>
                    {step.action}
                  </Text>
                  <Symbol name="arrow.right" size={14} color={colors.muted} />
                </View>
              </Pressable>
            );
          })}
        </>
      )}
    </Page>
  );
}
