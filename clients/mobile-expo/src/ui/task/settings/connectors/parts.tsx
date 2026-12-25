import { Image } from "expo-image";
import type { ReactNode } from "react";
import {
  Pressable,
  StyleSheet,
  Switch,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";
import { copyText } from "../../../../native/clipboard";
import { type as text, useAppearance } from "../../../appearance";
import { AppText, haptic, Symbol, type Tone } from "../../../shell/controls";
import { Group, Row } from "../../../shell/rows";
import { toast } from "../../../shell/toast";

/** For the scroll view of a page in the settings. */
export const pageProps = {
  contentInsetAdjustmentBehavior: "automatic",
  automaticallyAdjustKeyboardInsets: true,
  keyboardDismissMode: "on-drag",
  keyboardShouldPersistTaps: "handled",
  contentContainerStyle: { paddingBottom: 40 },
} as const;

type Mark = readonly [light: number, dark: number];
const same = (mark: number): Mark => [mark, mark];

const marks: ReadonlyMap<string, Mark> = new Map([
  [
    "slack",
    same(
      require("../../../../../../gui-app/src/assets/connector-marks/slack.svg"),
    ),
  ],
  [
    "teams",
    same(
      require("../../../../../../gui-app/src/assets/connector-marks/teams.svg"),
    ),
  ],
  [
    "telegram",
    same(
      require("../../../../../../gui-app/src/assets/connector-marks/telegram.svg"),
    ),
  ],
  [
    "jira",
    same(
      require("../../../../../../gui-app/src/assets/connector-marks/jira.svg"),
    ),
  ],
  [
    "pagerduty",
    same(
      require("../../../../../../gui-app/src/assets/connector-marks/pagerduty.svg"),
    ),
  ],
  [
    "discord",
    [
      require("../../../../../../gui-app/src/assets/connector-marks/discord-light.svg"),
      require("../../../../../../gui-app/src/assets/connector-marks/discord-dark.svg"),
    ],
  ],
  [
    "github",
    [
      require("../../../../../../gui-app/src/assets/connector-marks/github-light.svg"),
      require("../../../../../../gui-app/src/assets/connector-marks/github-dark.svg"),
    ],
  ],
  [
    "gitlab",
    [
      require("../../../../../../gui-app/src/assets/connector-marks/gitlab-light.svg"),
      require("../../../../../../gui-app/src/assets/connector-marks/gitlab-dark.svg"),
    ],
  ],
  [
    "linear",
    [
      require("../../../../../../gui-app/src/assets/connector-marks/linear-light.svg"),
      require("../../../../../../gui-app/src/assets/connector-marks/linear-dark.svg"),
    ],
  ],
  [
    "sentry",
    [
      require("../../../../../../gui-app/src/assets/connector-marks/sentry-light.svg"),
      require("../../../../../../gui-app/src/assets/connector-marks/sentry-dark.svg"),
    ],
  ],
]);

export function ServiceMark({ provider }: { provider: string }) {
  const { colors, dark } = useAppearance();
  const mark = marks.get(provider);
  return mark === undefined ? (
    <Symbol
      name={provider === "webhook" ? "link" : "puzzlepiece.extension"}
      size={18}
      color={colors.muted}
    />
  ) : (
    <Image
      accessible={false}
      contentFit="contain"
      source={mark[dark ? 1 : 0]}
      style={styles.mark}
    />
  );
}

/**
 * A row whose words open a page while its switch stays a control of its own.
 * Without `onPress` only the switch answers.
 */
export function SwitchRow({
  title,
  leading,
  children,
  toggle,
  onPress,
}: {
  title: string;
  leading: ReactNode;
  /** The lines under the title. */
  children: ReactNode;
  toggle: {
    readonly label: string;
    readonly on: boolean;
    readonly disabled: boolean;
    readonly onChange: (on: boolean) => void;
  } | null;
  onPress: (() => void) | null;
}) {
  const { colors } = useAppearance();
  const words = (
    <>
      {leading}
      <View style={styles.words}>
        <AppText kind="body">{title}</AppText>
        {children}
      </View>
      {onPress !== null && (
        <Symbol
          name="chevron.right"
          size={13}
          weight="semibold"
          color={colors.muted}
        />
      )}
    </>
  );
  return (
    <View style={styles.row}>
      {onPress === null ? (
        <View style={styles.main}>{words}</View>
      ) : (
        <Pressable
          accessibilityRole="button"
          onPress={onPress}
          style={({ pressed }) => [
            styles.main,
            pressed && { backgroundColor: colors.selected },
          ]}
        >
          {words}
        </Pressable>
      )}
      {toggle !== null && (
        <Switch
          accessibilityLabel={toggle.label}
          value={toggle.on}
          disabled={toggle.disabled}
          onValueChange={toggle.onChange}
          trackColor={{ true: colors.success }}
          style={styles.switch}
        />
      )}
    </View>
  );
}

/** A service that is not connected yet. */
export function ConnectRow({
  provider,
  title,
  disabled,
  onPress,
}: {
  provider: string;
  title: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Row
      title={title}
      leading={<ServiceMark provider={provider} />}
      trailing={
        <AppText kind="body" tone="accent">
          Connect
        </AppText>
      }
      disabled={disabled}
      onPress={onPress}
    />
  );
}

/** Something that went wrong or waits, and the one thing to do about it. */
export function Problem({
  line,
  tone,
  action,
}: {
  line: string;
  tone: Tone;
  action: {
    readonly label: string;
    readonly disabled: boolean;
    readonly onPress: () => void;
  } | null;
}) {
  return (
    <Group>
      <Row title={line} tone={tone} />
      {action !== null && (
        <Row
          title={action.label}
          tone="accent"
          disabled={action.disabled}
          onPress={action.onPress}
        />
      )}
    </Group>
  );
}

/** Text a person types elsewhere. A press copies the part a paste can use. */
export function CopyRow({
  title,
  subtitle,
  copy,
}: {
  title: string;
  subtitle: string | undefined;
  copy: string;
}) {
  const { colors } = useAppearance();
  return (
    <Row
      title={title}
      subtitle={subtitle}
      trailing={<Symbol name="doc.on.doc" size={16} color={colors.accent} />}
      onPress={() =>
        void copyText(copy).then(
          () => {
            haptic("success");
            toast({ message: "Copied" });
          },
          () => toast({ tone: "error", message: "Couldn’t copy." }),
        )
      }
    />
  );
}

export function Field({
  label,
  prefix,
  invalid,
  ...input
}: { label: string; prefix: string | null; invalid?: boolean } & Pick<
  TextInputProps,
  | "value"
  | "editable"
  | "placeholder"
  | "onChangeText"
  | "onSubmitEditing"
  | "autoFocus"
  | "keyboardType"
>) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.main, styles.row]}>
      {prefix !== null && (
        <AppText kind="body" tone="muted">
          {prefix}
        </AppText>
      )}
      <TextInput
        {...input}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        placeholderTextColor={colors.muted}
        returnKeyType="done"
        style={[
          text.body,
          styles.field,
          { color: invalid ? colors.danger : colors.text },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { width: 22, height: 22 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 50 },
  main: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  words: { flex: 1, gap: 2 },
  switch: { marginRight: 16 },
  field: { flex: 1, minHeight: 30, padding: 0 },
});
