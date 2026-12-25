import { useMemo, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import type { ComputerClient } from "../../../client";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { useEnvironments } from "../../settings/environments";
import {
  SettingsFrameProvider,
  type SettingsFrame,
  type SettingsSheet,
} from "../../settings/frame";

/** Settings' sandbox pages and sheets, opened from outside Settings. */
export function presentSandboxSheet(
  navigator: Navigator,
  computer: ComputerClient,
  { title, body, detents }: SettingsSheet,
): void {
  navigator.present({
    title,
    detents,
    render: () => (
      <SandboxFrame computer={computer}>
        {detents === "fit" ? (
          <ScrollView
            bounces={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: 16, paddingBottom: 28 }}
          >
            <View style={{ gap: 20 }}>{body}</View>
          </ScrollView>
        ) : (
          body
        )}
      </SandboxFrame>
    ),
  });
}

/** What Settings' sandbox parts read, answered by the app's own navigator. */
export function SandboxFrame({
  computer,
  children,
}: {
  computer: ComputerClient;
  children: ReactNode;
}) {
  const navigator = useNavigator();
  const environments = useEnvironments(computer, computer.name);
  const frame = useMemo<SettingsFrame>(
    () => ({
      computer,
      remote: computer.remote,
      account: computer.accountReads ?? null,
      hostName: computer.name,
      environments,
      open: (section) => navigator.openSettings(section),
      push: ({ title, body }) =>
        navigator.push({
          title,
          render: () => <SandboxFrame computer={computer}>{body}</SandboxFrame>,
        }),
      present: (sheet) => presentSandboxSheet(navigator, computer, sheet),
      back: () => navigator.back(),
      close: () => navigator.dismissAll(),
      switchHost: () => navigator.switchComputer(),
      signOut: () => navigator.signOut(),
      startTask: () => navigator.newTask(null),
    }),
    [computer, environments, navigator],
  );
  return (
    <SettingsFrameProvider value={frame}>{children}</SettingsFrameProvider>
  );
}
