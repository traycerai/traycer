import { type ReactNode, use } from "react";
import { ScrollView, View } from "react-native";

import { mobileStoreUpdateNote } from "@/components/host/client-update-copy";
import { common, useAppearance } from "../appearance";
import { EmptyState } from "./controls";
import { FrameContext, useFrame, type Trouble } from "./frame-context";
import { SkeletonRows } from "./rows";

/** What a page shows while the app has no computer to read from. */
function Waiting() {
  const { trouble, retry } = useFrame();
  const { colors } = useAppearance();
  if (!trouble)
    return (
      <View style={[common.fill, { backgroundColor: colors.background }]}>
        <SkeletonRows count={6} />
      </View>
    );
  const words = wordsFor(trouble);
  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
    >
      <EmptyState
        symbol={words.symbol}
        title={words.title}
        detail={words.detail}
        action={
          words.retry ? { label: "Try again", onPress: retry } : undefined
        }
      />
    </ScrollView>
  );
}
/** Whether a page that needs a computer has to wait for one. */
export function useWaiting() {
  const frame = use(FrameContext);
  if (!frame) return false;
  const { computer, hostId, trouble } = frame;
  // Traycer cloud has no `hostId`. It serves the pages through the trouble.
  return !computer || (!!trouble && hostId !== null);
}
/**
 * Draws `children` once there is a computer. Before sign-in there is no frame,
 * and nothing to wait for.
 */
export function NeedsComputer({ children }: { children: ReactNode }) {
  return useWaiting() ? <Waiting /> : children;
}

export function wordsFor({ kind, reason }: Trouble) {
  switch (kind) {
    case "no-computer":
      return {
        symbol: "desktopcomputer" as const,
        title: "No host connected",
        detail:
          "Open Traycer on your computer and sign in there to get started.",
        retry: true,
      };
    case "unreachable":
      return {
        symbol: "desktopcomputer.trianglebadge.exclamationmark" as const,
        title: "No host is available",
        detail:
          "Traycer can’t reach any of this account’s hosts right now. It will connect again on its own as soon as one comes back.",
        retry: true,
      };
    case "offline":
      return {
        symbol: "wifi.slash" as const,
        title: "Couldn’t load your hosts",
        detail:
          "Traycer couldn’t get this account’s list of hosts. It tries again every minute, or you can retry now.",
        retry: true,
      };
    case "app-too-old":
      return {
        symbol: "arrow.down.circle" as const,
        title: "Update Traycer to continue",
        detail: mobileStoreUpdateNote("ios"),
        retry: false,
      };
    case "host-too-old":
      return {
        symbol: "arrow.down.circle" as const,
        title: "Host update needed",
        detail:
          "That computer’s Traycer Host is running a version this app can’t talk to. Update it to continue. Its agents and history are untouched.",
        retry: true,
      };
    case "refused":
      return {
        symbol: "lock" as const,
        title: "This computer refused the connection",
        detail: reason ?? undefined,
        retry: true,
      };
  }
}
