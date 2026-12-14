import { useEffect, useState } from "react";
import { ActivityIndicator, StatusBar, View } from "react-native";
import type { Account, Client } from "../client";
import { common, useAppearance } from "./appearance";
import { ground } from "./auth/Brand";
import { SignInPage } from "./auth/SignInPage";
import { Workspace } from "./Workspace";

type Session = { account: Account; sample: boolean };

export function Prototype({ client, demo }: { client: Client; demo: Client }) {
  const theme = useAppearance();
  const [session, setSession] = useState<Session | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [restoreFailed, setRestoreFailed] = useState(false);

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
        setRestoreFailed(true);
        setRestoring(false);
      },
    );
    return () => {
      active = false;
    };
  }, [client]);

  return (
    <>
      <StatusBar
        barStyle={!session || theme.dark ? "light-content" : "dark-content"}
      />
      {session ? (
        <Workspace {...session} onSignOut={() => setSession(null)} />
      ) : restoring ? (
        <View
          style={[
            common.fill,
            { backgroundColor: ground, justifyContent: "center" },
          ]}
        >
          <ActivityIndicator
            color="#fff"
            accessibilityLabel="Opening Traycer"
          />
        </View>
      ) : (
        <SignInPage
          client={client}
          demo={demo}
          restoreFailed={restoreFailed}
          onOpen={(account, sample) => {
            setRestoreFailed(false);
            setSession({ account, sample });
          }}
        />
      )}
    </>
  );
}
