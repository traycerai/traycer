import type { TaskDrafts } from "./create/taskDrafts";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, AppState, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Account, Computer, ComputerClient } from "../client";
import { Action, common, useAppearance } from "./appearance";
import { Drafts } from "./drafts";
import {
  loadSession,
  restoreWorkspace,
  type InitialWorkspace,
} from "./openTasks";
import { Choices } from "./parts";
import { orderHosts, resumePage } from "./startup";
import { Shell } from "./Shell";

interface Connection {
  client: ComputerClient;
  hostId: string;
  initial: InitialWorkspace;
}

export function Workspace({
  account,
  sample,
  onSignOut,
}: {
  account: Account;
  sample: boolean;
  onSignOut: () => void;
}) {
  const { colors } = useAppearance();
  const [drafts] = useState(() => new Drafts());
  const [connection, setConnection] = useState<Connection | null>(null);
  const [picker, setPicker] = useState<readonly Computer[] | null>(null);
  const [error, fail] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [attempt, retry] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [draft, setDraft] = useState<TaskDrafts>({ text: "", saved: [] });
  const signOut = useCallback(async () => {
    setLeaving(true);
    try {
      await account.signOut();
      onSignOut();
    } catch {
      setConnection(null);
      setLeaving(false);
      Alert.alert("Couldn’t sign out", "Try again.");
    }
  }, [account, onSignOut]);

  useEffect(() => {
    if (leaving) return;
    let active = true;
    let live: ComputerClient | undefined;
    const saved = loadSession(account.userId);
    async function start() {
      const available = orderHosts(
        await account.computers(),
        target ?? saved?.host ?? null,
      );
      if (!active) return;
      if (!available.length) {
        fail(
          "No host connected. Connect a host from this device to get started.",
        );
        return;
      }
      const candidates = target
        ? available.filter((item) => item.hostId === target)
        : available;
      for (const { hostId } of candidates) {
        let client: ComputerClient;
        try {
          client = await account.connect(hostId);
        } catch {
          if (!active) return;
          continue;
        }
        if (!active) {
          client.dispose();
          return;
        }
        live = client;
        try {
          const initial = await restoreWorkspace(client, saved);
          if (active)
            setConnection({
              hostId,
              client,
              initial:
                !target && saved && saved.host !== hostId
                  ? { ...initial, preserveUntilNavigation: true }
                  : initial,
            });
        } catch {
          // An unavailable saved tab shouldn't gate access to a new task.
          if (active)
            setConnection({
              hostId,
              client,
              initial: {
                tabs: [],
                page: resumePage([], null, []),
                preserveUntilNavigation: true,
              },
            });
        }
        return;
      }
      if (active)
        fail(
          "Couldn’t connect to your computer. Make sure Traycer is running.",
        );
    }
    void start().catch(() => {
      if (active) fail("Couldn’t reach Traycer. Check your connection.");
    });
    return () => {
      active = false;
      live?.dispose();
    };
  }, [account, attempt, leaving, target]);
  function reconnect() {
    setTarget(null);
    fail("");
    setConnection(null);
    retry((n) => n + 1);
  }
  useEffect(() => {
    if (!error) return;
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") reconnect();
    });
    return () => listener.remove();
  }, [error]);
  async function switchHost() {
    try {
      const available = await account.computers();
      if (!available.length) {
        Alert.alert(
          "No host connected",
          "Open Traycer on a computer and try again.",
        );
        return;
      }
      setPicker(available);
    } catch {
      Alert.alert("Couldn’t load computers", "Check your connection.");
    }
  }
  if (leaving || !connection)
    return (
      <SafeAreaView
        style={[common.center, { backgroundColor: colors.background }]}
      >
        {!error || leaving ? (
          <ActivityIndicator
            accessibilityLabel="Opening Traycer"
            color={colors.muted}
          />
        ) : (
          <>
            <Text style={[common.body, { color: colors.text }]}>{error}</Text>
            <Action label="Try again" onPress={reconnect} />
            <Action
              label={sample ? "Exit sample" : "Sign out"}
              onPress={signOut}
            />
          </>
        )}
      </SafeAreaView>
    );
  return (
    <View style={[common.fill, { backgroundColor: colors.background }]}>
      <Shell
        key={connection.hostId}
        computer={connection.client}
        hostId={connection.hostId}
        drafts={drafts}
        draft={draft}
        changeDraft={setDraft}
        initial={connection.initial}
        switchHost={() => void switchHost()}
        signOut={signOut}
      />
      {picker && (
        <Choices
          title="Computer"
          close={() => setPicker(null)}
          options={picker.map((item) => ({
            title: item.name,
            icon: item.hostId === connection.hostId ? "check" : "monitor",
            action: () => {
              if (item.hostId === connection.hostId) return;
              setConnection(null);
              setTarget(item.hostId);
            },
          }))}
        />
      )}
    </View>
  );
}
