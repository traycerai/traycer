import { useCallback, useState } from "react";
import { Alert } from "react-native";
import type { Account } from "../client";
import { onAccountLeft, onAccountRetired } from "./auth/account-scope";
import { Shell } from "./Shell";
import { forgetFrame, loadFrame } from "./shell/session";
import { dropTargets } from "./shell/targets";
import { clearToast } from "./shell/toast";
import { useComputer } from "./shell/useComputer";

onAccountLeft(() => {
  dropTargets();
  clearToast();
});
onAccountRetired(forgetFrame);

/** One account's app, from its last view on this phone to its sign-out. */
export function Workspace({
  account,
  sample,
  onSignOut,
}: {
  account: Account;
  sample: boolean;
  onSignOut: () => void;
}) {
  const { userId } = account;
  const [saved] = useState(() => loadFrame(userId));
  const signOut = useCallback(async () => {
    try {
      await account.signOut();
      onSignOut();
    } catch {
      Alert.alert("Couldn’t sign out", "Please try again.");
    }
  }, [account, onSignOut]);
  const { computer, hostId, trouble, retry, choose } = useComputer({
    account,
    preferred: saved?.hostId ?? null,
  });
  return (
    <Shell
      userId={userId}
      sample={sample}
      saved={saved}
      computer={computer}
      hostId={hostId}
      trouble={trouble}
      retry={retry}
      computers={() => account.computers()}
      useComputer={choose}
      signOut={() => void signOut()}
    />
  );
}
