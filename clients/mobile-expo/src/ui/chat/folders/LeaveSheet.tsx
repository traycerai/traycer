import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import { teardownHolderRowKey } from "@/lib/worktree/owner-teardown-snapshot";
import { formatHolderSentence } from "@/lib/worktree/teardown-holder-copy";
import { AppText, Group, haptic, PrimaryButton, Row } from "../../parts";
import { type Navigator, useNavigator } from "../../shell/navigator";

type Choice = "submit" | "save" | "remove";

const words: Record<
  Choice,
  { readonly title: string; readonly text: string; readonly go: string }
> = {
  submit: {
    title: "Send in the new folder?",
    text: "Sending this message will switch folders and stop the processes below.",
    go: "Send and switch",
  },
  save: {
    title: "Send in the new folder?",
    text: "Sending this message will switch folders and stop the processes below.",
    go: "Save",
  },
  remove: {
    title: "Remove this folder?",
    text: "These processes run in this folder and will stop if you remove it.",
    go: "Stop and remove now",
  },
};

/** What could not be stopped, by {@link teardownHolderRowKey}. */
export type Failures = Readonly<Record<string, string>>;

interface Leave {
  readonly choice: Choice;
  readonly holders: readonly WorktreeBusyHolder[];
  /** Resolves to null when it went through. `left` aborts once the sheet closes. */
  readonly go: (left: AbortSignal) => Promise<Failures | null>;
}

/** Asks before a folder change that stops running commands. */
export function askToLeave(navigator: Navigator, leave: Leave) {
  haptic("warning");
  navigator.present({
    title: words[leave.choice].title,
    detents: "fit",
    render: () => <LeaveSheet {...leave} />,
  });
}

function LeaveSheet({ choice, holders, go }: Leave) {
  const navigator = useNavigator();
  const [failures, setFailures] = useState<Failures>({});
  const [busy, setBusy] = useState(false);
  const shown = useRef<AbortController | null>(null);
  useEffect(() => {
    const here = new AbortController();
    shown.current = here;
    return () => here.abort();
  }, []);
  const { text, go: label } = words[choice];

  const confirm = async () => {
    const here = shown.current?.signal;
    if (here === undefined) return;
    setBusy(true);
    const failed = await go(here);
    if (here.aborted) return;
    if (failed === null) {
      navigator.back();
      return;
    }
    haptic("error");
    setFailures(failed);
    setBusy(false);
  };
  return (
    <ScrollView
      alwaysBounceVertical={false}
      contentContainerStyle={styles.page}
    >
      <AppText kind="subhead" tone="muted" style={styles.words}>
        {text}
      </AppText>
      <Group>
        {holders.map((holder) => {
          const key = teardownHolderRowKey(holder);
          return (
            <Row
              key={key}
              symbol="terminal"
              title={formatHolderSentence(holder, NO_NAMES)}
              subtitle={failures[key]}
              tone={key in failures ? "error" : undefined}
            />
          );
        })}
      </Group>
      <View style={styles.buttons}>
        <PrimaryButton
          label={label}
          kind={choice === "remove" ? "destructive" : "primary"}
          busy={busy}
          onPress={() => void confirm()}
        />
        <PrimaryButton
          label="Cancel"
          kind="secondary"
          onPress={() => navigator.back()}
        />
      </View>
    </ScrollView>
  );
}
/** Only commands are listed here, and those are named by themselves. */
const NO_NAMES: ReadonlyMap<string, string> = new Map();

const styles = StyleSheet.create({
  page: { paddingBottom: 24 },
  words: { paddingHorizontal: 20, paddingTop: 4 },
  buttons: { gap: 10, paddingHorizontal: 20, paddingTop: 16 },
});
