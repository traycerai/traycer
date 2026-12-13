import Feather from "@expo/vector-icons/Feather";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Account, Chat, Computer, ComputerClient, Task } from "../client";
import { Action, common, Loading, useAppearance } from "./appearance";
import { ChatScreen } from "./ChatScreen";
import { Drafts } from "./drafts";

type Connection = { hostId: string; client: ComputerClient };

type Routes = {
  Computers: undefined;
  Tasks: Computer;
  Chats: { hostId: string; task: Task };
  Thread: { hostId: string; taskId: string; chat: Chat };
};
const Stack = createNativeStackNavigator<Routes>();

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
  const [leaving, setLeaving] = useState(false);
  const computers = useCallback(() => account.computers(), [account]);

  async function signOut() {
    setLeaving(true);
    try {
      await account.signOut();
      onSignOut();
    } catch {
      setLeaving(false);
      Alert.alert("Couldn’t sign out", "Try again.");
    }
  }

  if (leaving)
    return (
      <View style={[common.fill, { backgroundColor: colors.background }]}>
        <Loading label={sample ? "Closing sample…" : "Signing out…"} />
      </View>
    );
  return (
    <Stack.Navigator
      screenOptions={{
        headerBackButtonDisplayMode: "minimal",
        headerTintColor: colors.text,
        headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.background },
        headerRight: sample
          ? () => <Text style={{ color: colors.muted }}>Sample</Text>
          : undefined,
      }}
    >
      <Stack.Screen
        name="Computers"
        options={{
          headerRight: () => (
            <Action
              label={sample ? "Exit sample" : "Sign out"}
              onPress={signOut}
            />
          ),
        }}
      >
        {({ navigation }) => (
          <Directory
            section={sample ? "Sample" : "Staging"}
            icon="monitor"
            load={computers}
            empty="Open Traycer on your computer and sign in to see it here."
            onOpen={(item) => navigation.navigate("Tasks", item)}
          />
        )}
      </Stack.Screen>
      <Stack.Screen
        name="Tasks"
        options={({ route }) => ({ title: route.params.name })}
      >
        {({ route, navigation }) => (
          <Tasks
            key={route.params.hostId}
            account={account}
            hostId={route.params.hostId}
            computer={
              connection?.hostId === route.params.hostId
                ? connection.client
                : null
            }
            setConnection={setConnection}
            onOpen={(item) =>
              navigation.navigate("Chats", {
                hostId: route.params.hostId,
                task: item,
              })
            }
          />
        )}
      </Stack.Screen>
      <Stack.Screen
        name="Chats"
        options={({ route }) => ({ title: route.params.task.title })}
      >
        {({ route, navigation }) =>
          connection?.hostId === route.params.hostId ? (
            <Chats
              computer={connection.client}
              taskId={route.params.task.id}
              onOpen={(chat) =>
                navigation.navigate("Thread", {
                  hostId: route.params.hostId,
                  taskId: route.params.task.id,
                  chat,
                })
              }
            />
          ) : null
        }
      </Stack.Screen>
      <Stack.Screen
        name="Thread"
        options={({ route }) => ({
          title: route.params.chat.title,
          headerStyle: { backgroundColor: colors.card },
        })}
      >
        {({ route }) =>
          connection?.hostId === route.params.hostId ? (
            <ChatScreen
              computer={connection.client}
              drafts={drafts}
              sample={sample}
              {...route.params}
            />
          ) : null
        }
      </Stack.Screen>
    </Stack.Navigator>
  );
}

function Tasks({
  account,
  hostId,
  computer,
  setConnection,
  onOpen,
}: {
  account: Account;
  hostId: string;
  computer: ComputerClient | null;
  setConnection: (value: Connection | null) => void;
  onOpen: (item: Task) => void;
}) {
  const { colors } = useAppearance();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let connection: ComputerClient | undefined;
    void account.connect(hostId).then(
      (client) => {
        if (!active) {
          client.dispose();
          return;
        }
        connection = client;
        setConnection({ hostId, client });
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
      connection?.dispose();
      setConnection(null);
    };
  }, [account, hostId, setConnection, attempt]);

  const load = useCallback(async () => {
    if (!computer) return [];
    return computer.tasks();
  }, [computer]);
  if (failed) {
    return (
      <View style={common.center}>
        <Text style={[common.body, { color: colors.text }]}>
          Couldn’t connect to this computer.
        </Text>
        <Action
          label="Try again"
          onPress={() => {
            setFailed(false);
            setAttempt(attempt + 1);
          }}
        />
      </View>
    );
  }
  if (!computer) return <Loading label="Connecting…" />;
  return (
    <Directory
      section="Tasks"
      icon="layers"
      load={load}
      empty="No tasks on this computer yet."
      onOpen={onOpen}
    />
  );
}

function Chats({
  computer,
  taskId,
  onOpen,
}: {
  computer: ComputerClient;
  taskId: string;
  onOpen: (item: Chat) => void;
}) {
  const load = useCallback(() => computer.chats(taskId), [computer, taskId]);
  return (
    <Directory
      section="Chats"
      icon="message-square"
      load={load}
      empty="No chats in this task yet."
      onOpen={onOpen}
    />
  );
}

function Directory<T extends Computer | Task | Chat>({
  section,
  icon,
  load,
  empty,
  onOpen,
}: {
  section: string;
  icon: "monitor" | "layers" | "message-square";
  load: () => Promise<readonly T[]>;
  empty: string;
  onOpen: (item: T) => void;
}) {
  const { colors } = useAppearance();
  const [items, setItems] = useState<readonly T[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    void load().then(
      (rows) => {
        if (!active) return;
        setItems(rows);
        setLoading(false);
      },
      () => {
        if (!active) return;
        setFailed(true);
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [load, revision]);

  function refresh() {
    setFailed(false);
    setLoading(true);
    setRevision((value) => value + 1);
  }

  if (loading && items.length === 0) return <Loading label="Loading…" />;
  return (
    <SafeAreaView edges={["left", "right", "bottom"]} style={common.fill}>
      <FlatList
        contentContainerStyle={styles.list}
        data={items}
        keyExtractor={(item) => ("hostId" in item ? item.hostId : item.id)}
        refreshing={loading}
        onRefresh={refresh}
        ListHeaderComponent={
          <>
            <Text
              accessibilityRole="header"
              style={[styles.section, { color: colors.muted }]}
            >
              {section}
            </Text>
            {failed && (
              <View style={styles.error}>
                <Text
                  accessibilityRole="alert"
                  style={[common.body, { color: colors.error }]}
                >
                  Couldn’t load this list.
                </Text>
                <Action label="Try again" onPress={refresh} />
              </View>
            )}
          </>
        }
        ListEmptyComponent={
          !failed ? (
            <View style={common.center}>
              <Feather name={icon} size={28} color={colors.muted} />
              <Text style={[common.body, { color: colors.muted }]}>
                {empty}
              </Text>
              <Action label="Refresh" onPress={refresh} />
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityLabel={"hostId" in item ? item.name : item.title}
            accessibilityRole="button"
            onPress={() => onOpen(item)}
            style={({ pressed }) => [
              styles.row,
              pressed && { backgroundColor: colors.sent },
            ]}
          >
            <Feather name={icon} size={19} color={colors.primary} />
            <Text
              numberOfLines={2}
              style={[styles.name, { color: colors.text }]}
            >
              {"hostId" in item ? item.name : item.title}
            </Text>
            <Feather name="chevron-right" size={16} color={colors.muted} />
          </Pressable>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 1, paddingHorizontal: 8, paddingBottom: 16 },
  section: {
    paddingHorizontal: 12,
    paddingTop: 18,
    paddingBottom: 8,
    textTransform: "uppercase",
    fontSize: 12,
    letterSpacing: 0.7,
    fontWeight: "600",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 13,
    padding: 12,
    minHeight: 52,
    borderRadius: 12,
  },
  name: { flex: 1, fontSize: 17, lineHeight: 23 },
  error: { padding: 12 },
});
