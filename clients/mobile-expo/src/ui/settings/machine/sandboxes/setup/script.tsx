import { notificationAsync, NotificationFeedbackType } from "expo-haptics";
import { useEffect, useRef } from "react";
import { Platform, StyleSheet, TextInput } from "react-native";
import {
  isStaleSetupError,
  type SandboxSetupOs,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import { platformName } from "@/components/sandbox-setup/sandbox-setup-platforms";
import { useAppearance } from "../../../../appearance";
import { MONO } from "../../../../resources/files/CodeView";
import { useCodeSize } from "../../../../resources/files/preferences";
import {
  Group,
  Note,
  Page,
  Pending,
  Row,
  confirmDestructive,
} from "../../../controls";
import { useBarButtons, useSettings } from "../../../frame";
import { useCell, useHeld } from "../../cell";
import { Refusal } from "../parts";
import { PILL, SetupFailed } from "./parts";
import { editable, type SetupStore } from "./store";

export const scriptTitle = (os: SandboxSetupOs) =>
  `Setup script (${platformName(os)})`;

/** One system's setup script, whole. Editors change it here. */
export function ScriptPage({
  store,
  os,
}: {
  store: SetupStore;
  os: SandboxSetupOs;
}) {
  const { colors } = useAppearance();
  const { back } = useSettings();
  const size = useCodeSize();
  const reading = useCell(store.settings[os]);
  const { draft, saving, error } = useHeld(store.scripts)[os];
  const { pending } = useHeld(store.repositories);
  const value = reading.data?.value ?? null;
  const settings = value?.setup.enabled === true ? value : null;
  const approved = settings?.approved ?? null;
  const begin = editable(store.environmentId, settings);
  // A save repeats whether the script needs secrets, which only this says.
  const version = useCell(
    begin === null ? null : store.version(begin.baseVersionId),
  );
  const read = version.data?.value?.version;
  const needsSecrets =
    read !== undefined && "content" in read ? read.content.needsSecrets : null;
  // A save's own answer moves the approved version before the draft goes.
  const stale =
    draft !== null &&
    !saving &&
    (isStaleSetupError(error) || draft.baseVersionId !== begin?.baseVersionId);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  useBarButtons(
    "right",
    begin === null
      ? []
      : [
          {
            label: saving ? "Saving…" : "Save",
            symbol: null,
            menu: null,
            disabled:
              draft === null || stale || saving || needsSecrets === null,
            onPress: () => {
              if (needsSecrets === null) return;
              void store.saveScript(os, needsSecrets).then((saved) => {
                if (!saved) return;
                void notificationAsync(NotificationFeedbackType.Success);
                if (shown.current) back();
              });
            },
          },
        ],
  );

  const script = draft?.script ?? approved?.script ?? null;
  if (script === null)
    return (
      <Page refresh={store.reread}>
        {settings !== null ? (
          <Note>
            {approved === null
              ? `${platformName(os)} sandboxes start blank until an agent sets them up.`
              : "Only editors can see the script."}
          </Note>
        ) : reading.failed ? (
          <SetupFailed
            error={reading.error}
            retrying={reading.loading}
            onRetry={() => void store.reread()}
          />
        ) : reading.data === null ? (
          <Pending label="the script" reading={reading} />
        ) : (
          <Note>Setup is off for this environment.</Note>
        )}
      </Page>
    );
  const versionFailed =
    begin !== null &&
    (version.failed || (version.data !== null && needsSecrets === null));
  return (
    <Page>
      {stale && (
        <Group title={PILL.changed}>
          <Row
            label="Discard and reload"
            symbol="arrow.counterclockwise"
            destructive
            onPress={() => store.discard(os)}
          />
        </Group>
      )}
      {error !== null && !saving && draft !== null && !stale && (
        <Refusal>{setupErrorText.save}</Refusal>
      )}
      {versionFailed && (
        <SetupFailed
          error={version.error}
          retrying={version.loading}
          onRetry={() => void version.refresh()}
        />
      )}
      <Group>
        <TextInput
          accessibilityLabel={scriptTitle(os)}
          multiline
          scrollEnabled={false}
          editable={begin !== null && !saving && pending === null}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          // The other keyboards turn quotes and dashes into typographic ones.
          keyboardType={Platform.OS === "ios" ? "ascii-capable" : "default"}
          value={script}
          onChangeText={(text) => store.change(os, text)}
          style={[
            styles.script,
            { color: colors.text, fontSize: size, lineHeight: size * 1.5 },
          ]}
        />
      </Group>
      {draft !== null && !stale && (
        <Group>
          <Row
            label="Discard changes"
            destructive
            disabled={saving}
            onPress={() =>
              confirmDestructive({
                title: "Discard your changes?",
                message: "The script goes back to the saved one.",
                action: "Discard",
                onConfirm: () => store.discard(os),
              })
            }
          />
        </Group>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  script: {
    fontFamily: MONO,
    padding: 16,
    minHeight: 320,
    textAlignVertical: "top",
  },
});
