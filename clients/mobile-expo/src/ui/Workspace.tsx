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
import type { Account, Computer, ComputerClient } from "../client";
import { Action, common, Loading, useAppearance } from "./appearance";
import { Shell } from "./Shell";
import { Drafts } from "./drafts";

type Routes = { Computers: undefined; Workspace: Computer };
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
            onOpen={(item) => navigation.navigate("Workspace", item)}
          />
        )}
      </Stack.Screen>
      <Stack.Screen
        name="Workspace"
        options={{ headerShown: false, gestureEnabled: false }}
      >
        {({ route, navigation }) => (
          <Connect
            key={route.params.hostId}
            account={account}
            hostId={route.params.hostId}
            drafts={drafts}
            switchHost={() => navigation.goBack()}
            signOut={signOut}
          />
        )}
      </Stack.Screen>
    </Stack.Navigator>
  );
}

function Connect({
  account,
  hostId,
  drafts,
  switchHost,
  signOut,
}: {
  account: Account;
  hostId: string;
  drafts: Drafts;
  switchHost: () => void;
  signOut: () => void;
}) {
  const [computer, connected] = useState<ComputerClient | null>(null);
  const [attempt, retry] = useState(0);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    let client: ComputerClient | undefined;
    void account.connect(hostId).then(
      (value) => {
        if (!active) {
          value.dispose();
          return;
        }
        client = value;
        connected(value);
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
      client?.dispose();
    };
  }, [account, hostId, attempt]);
  if (!computer)
    return (
      <SafeAreaView style={common.fill}>
        {failed ? (
          <View style={common.center}>
            <Action
              label="Couldn’t connect. Try again"
              onPress={() => {
                fail(false);
                retry((n) => n + 1);
              }}
            />
          </View>
        ) : (
          <Loading label="Connecting…" />
        )}
        <Action label="Back to computers" onPress={switchHost} />
      </SafeAreaView>
    );
  return (
    <Shell
      computer={computer}
      hostId={hostId}
      drafts={drafts}
      switchHost={switchHost}
      signOut={signOut}
    />
  );
}

function Directory({
  section,
  icon,
  load,
  empty,
  onOpen,
}: {
  section: string;
  icon: "monitor";
  load: () => Promise<readonly Computer[]>;
  empty: string;
  onOpen: (item: Computer) => void;
}) {
  const { colors } = useAppearance();
  const [items, setItems] = useState<readonly Computer[]>([]);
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
        keyExtractor={(item) => item.hostId}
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
            accessibilityLabel={item.name}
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
              {item.name}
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
