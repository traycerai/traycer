import { NavigationContainer } from "@react-navigation/native";
import { useEffect, useRef, useState } from "react";
import {
  Image,
  Linking,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Account, Client } from "../client";
import { Action, common, Loading, useAppearance } from "./appearance";
import { Workspace } from "./Workspace";

type Session = { account: Account; sample: boolean };
type Approval = { code: string; url: string };

export function Prototype({ client, demo }: { client: Client; demo: Client }) {
  const theme = useAppearance();
  const [session, setSession] = useState<Session | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState("");
  const [approval, setApproval] = useState<Approval | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    let active = true;
    void client.restore().then(
      (account) => {
        if (!active) return;
        if (account) setSession({ account, sample: false });
        setRestoring(false);
      },
      () => {
        if (!active) return;
        setError("Couldn’t restore your session. Sign in again.");
        setRestoring(false);
      },
    );
    return () => {
      active = false;
      pending.current?.abort();
    };
  }, [client]);

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setSigningIn(false);
    setApproval(null);
    setError("");
  }

  async function signIn(sample: boolean) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setError("");
    setSigningIn(true);
    try {
      const account = await (sample ? demo : client).signIn((code, url) => {
        if (pending.current === controller && !signal.aborted)
          setApproval({ code, url });
      }, signal);
      if (!signal.aborted) setSession({ account, sample });
    } catch {
      if (!signal.aborted)
        setError(
          sample ? "Couldn’t open the sample." : "Couldn’t sign in. Try again.",
        );
    } finally {
      if (!signal.aborted) {
        pending.current = null;
        setSigningIn(false);
        setApproval(null);
      }
    }
  }

  async function openApproval() {
    const attempt = pending.current;
    if (!approval || !attempt) return;
    setError("");
    try {
      await Linking.openURL(approval.url);
    } catch {
      if (pending.current === attempt)
        setError("Couldn’t open your browser. Try again.");
    }
  }

  const { colors } = theme;
  return (
    <>
      <StatusBar barStyle={theme.dark ? "light-content" : "dark-content"} />
      {session ? (
        <NavigationContainer theme={theme}>
          <Workspace {...session} onSignOut={() => setSession(null)} />
        </NavigationContainer>
      ) : (
        <SafeAreaView style={[common.fill, { backgroundColor: colors.card }]}>
          {restoring ? (
            <Loading label="Opening Traycer…" />
          ) : (
            <ScrollView contentContainerStyle={styles.page}>
              <View style={styles.intro}>
                <Image
                  accessible={false}
                  source={require("../../../gui-app/src/assets/soundtrack/traycer-icon.png")}
                  style={styles.logo}
                />
                <Text
                  accessibilityRole="header"
                  style={[styles.title, { color: colors.text }]}
                >
                  {approval ? "Approve in your browser" : "Traycer"}
                </Text>
                <Text style={[common.body, { color: colors.muted }]}>
                  {approval
                    ? "Check that the codes match, then approve and return here."
                    : "Start a task or pick up where you left off on your computer."}
                </Text>
                {approval && (
                  <Text
                    selectable
                    style={[
                      styles.code,
                      { color: colors.text, backgroundColor: colors.sent },
                    ]}
                  >
                    {approval.code}
                  </Text>
                )}
              </View>
              <View style={styles.actions}>
                {error !== "" && (
                  <Text
                    accessibilityRole="alert"
                    style={[common.body, { color: colors.error }]}
                  >
                    {error}
                  </Text>
                )}
                {signingIn && !approval ? (
                  <Loading label="Opening…" />
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={approval ? openApproval : () => signIn(false)}
                    style={({ pressed }) => [
                      styles.primary,
                      { backgroundColor: colors.text },
                      pressed && common.pressed,
                    ]}
                  >
                    <Text style={[styles.label, { color: colors.card }]}>
                      {approval ? "Open approval page" : "Sign in to staging"}
                    </Text>
                  </Pressable>
                )}
                {signingIn ? (
                  <Action label="Cancel" onPress={cancel} />
                ) : (
                  <Action
                    label="Try a sample workspace"
                    onPress={() => signIn(true)}
                  />
                )}
              </View>
            </ScrollView>
          )}
        </SafeAreaView>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, alignItems: "center", padding: 24 },
  intro: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    maxWidth: 320,
    paddingVertical: 40,
  },
  logo: { height: 88, width: 88 },
  title: {
    fontSize: 32,
    fontWeight: "700",
    textAlign: "center",
    letterSpacing: -0.8,
  },
  code: {
    fontSize: 24,
    fontWeight: "600",
    letterSpacing: 3,
    marginTop: 12,
    borderRadius: 12,
    overflow: "hidden",
    padding: 16,
  },
  actions: { width: "100%", maxWidth: 400, gap: 10 },
  primary: {
    minHeight: 52,
    padding: 14,
    borderRadius: 16,
    justifyContent: "center",
  },
  label: { textAlign: "center", fontSize: 17, fontWeight: "600" },
});
