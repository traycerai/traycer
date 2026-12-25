import { Image } from "expo-image";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ActivityIndicator, StatusBar, StyleSheet, View } from "react-native";
import { useOnboardingDue } from "@/stores/onboarding/onboarding-store";
import { accountFor } from "../../account";
import type { Account, Client } from "../../client";
import { CopyDetails } from "../../native/diagnostics/CopyDetails";
import { common, useAppearance } from "../appearance";
import { FirstRunWelcome } from "../onboarding/FirstRunWelcome";
import { AppStack } from "../shell/stack";
import { ground } from "./Brand";
import { onAccountLeft } from "./account-scope";
import { Copy, paper, quiet } from "./controls";
import { useIncomingLinkCodes } from "./links";
import { runnerHost, startSession, useSession, type SignedIn } from "./session";
import { Welcome } from "./Welcome";

// Pictures from chats and pull requests, kept in one cache for the whole app.
onAccountLeft(() => {
  void Image.clearMemoryCache().catch(() => undefined);
  void Image.clearDiskCache().catch(() => undefined);
});

export interface OpenSession {
  readonly account: Account;
  /** The built-in example workspace, with nothing behind it. */
  readonly sample: boolean;
  /** Call it once `account.signOut()` has finished. */
  readonly onSignOut: () => void;
}

/** Draws `children` while someone is signed in, and the way in otherwise. */
export function AuthGate({
  demo,
  children,
}: {
  demo: Client;
  children: (session: OpenSession) => ReactNode;
}) {
  const theme = useAppearance();
  const session = useSession();
  const [example, setExample] = useState<Account | null>(null);
  useIncomingLinkCodes();

  const openSample = useCallback(() => {
    void demo
      .signIn(() => undefined, new AbortController().signal)
      .then(setExample);
  }, [demo]);
  useEffect(() => {
    if (demo.opensAtStart) openSample();
    else startSession();
  }, [demo, openSample]);
  // The stack remounts its first screen when the component changes.
  const stage = useCallback(
    () => <Welcome openSample={openSample} />,
    [openSample],
  );

  if (session.kind === "signed-in")
    return (
      <>
        <StatusBar barStyle={theme.dark ? "light-content" : "dark-content"} />
        <Admitted key={session.signedIn.userId} signedIn={session.signedIn}>
          {children}
        </Admitted>
      </>
    );
  if (example !== null)
    return (
      <>
        <StatusBar barStyle={theme.dark ? "light-content" : "dark-content"} />
        {children({
          account: example,
          sample: true,
          onSignOut: () => {
            setExample(null);
            startSession();
          },
        })}
      </>
    );
  return (
    <>
      <StatusBar barStyle="light-content" />
      {session.kind === "signed-out" ? (
        <AppStack stage={stage} onChange={ignore} />
      ) : (
        <Between
          label={
            session.kind === "starting"
              ? "Checking your sign-in"
              : "Signing out"
          }
        />
      )}
    </>
  );
}
function ignore() {}

function Admitted({
  signedIn,
  children,
}: {
  signedIn: SignedIn;
  children: (session: OpenSession) => ReactNode;
}) {
  const due = useOnboardingDue();
  const account = useMemo(
    () => accountFor({ signedIn, runnerHost }),
    [signedIn],
  );
  return (
    <View style={common.fill}>
      {children({ account, sample: false, onSignOut: ignore })}
      {due && <FirstRunWelcome />}
    </View>
  );
}

/** Plain, like the launch screen, until it lasts long enough to wonder about. */
function Between({ label }: { label: string }) {
  const [wait, setWait] = useState<"short" | "slow" | "long" | "stuck">(
    "short",
  );
  useEffect(() => {
    const timers = [
      setTimeout(() => setWait("slow"), 800),
      setTimeout(() => setWait("long"), 3_000),
      setTimeout(() => setWait("stuck"), 10_000),
    ];
    return () => timers.forEach(clearTimeout);
  }, []);
  return (
    <View style={styles.between}>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
        style={styles.wait}
      >
        {wait !== "short" && <ActivityIndicator color={paper} />}
      </View>
      {(wait === "long" || wait === "stuck") && (
        <View style={styles.help}>
          <Copy kind="subhead" color={quiet} style={styles.label}>
            {label}…
          </Copy>
          {wait === "stuck" && <CopyDetails problem={label} color={quiet} />}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  between: {
    flex: 1,
    backgroundColor: ground,
    alignItems: "center",
    justifyContent: "center",
  },
  wait: { minWidth: 44, minHeight: 44, justifyContent: "center" },
  // Below the middle, so the spinner stays where it was.
  help: { position: "absolute", top: "50%", width: "100%", marginTop: 32 },
  label: { textAlign: "center", paddingHorizontal: 32 },
});
