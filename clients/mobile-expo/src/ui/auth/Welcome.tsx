import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import {
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuthDeviceProgress } from "@/hooks/auth/use-auth-device-progress";
import { useAuthLinkLoginProgress } from "@/hooks/auth/use-auth-link-login-progress";
import { useAuthServiceError } from "@/hooks/auth/use-auth-service-error";
import { getClientAppVersionLabel } from "@/lib/app-version";
import { AUTH_ERROR_ACCOUNT_UNAVAILABLE } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLinkLoginDeepLinkOutcomeStore } from "@/stores/auth/link-login-deep-link-outcome-store";
import { CopyDetails } from "../../native/diagnostics/CopyDetails";
import { recordStep } from "../../native/diagnostics/record";
import { AppText, haptic } from "../shell/controls";
import { Toasts } from "../shell/toast";
import { BrandMark, BrandSplash, ground, PhotoBloom } from "./Brand";
import { BrowserApproval } from "./BrowserApproval";
import { CodeSheet } from "./CodeSheet";
import { AuthButton, Copy, paper, quiet, TextButton } from "./controls";
import { LinkApproval } from "./LinkApproval";
import { readLinkCode } from "./link-code";
import { redeemLinkCode } from "./links";
import {
  codeNotice,
  refusals,
  signInError,
  UNANSWERED,
  type CodeNotice,
} from "./messages";
import { QrScanner, type ScanResult } from "./QrScanner";
import { authService, checkAgain, runnerHost, useSession } from "./session";

export function Welcome({ openSample }: { openSample: () => void }) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const navigation =
    useNavigation<NativeStackNavigationProp<{ stage: undefined }>>();
  // Inside a native stack the front screen picks the status bar's color, and
  // `<StatusBar>` is ignored.
  useLayoutEffect(() => {
    navigation.setOptions({ statusBarStyle: "light" });
  }, [navigation]);
  const session = useSession();
  const refusal = session.kind === "signed-out" ? session.refusal : null;
  const stored = session.kind === "signed-out" ? session.stored : "none";
  const unopened = stored !== "none";
  let reason: string | null = null;
  if (refusal !== null) reason = refusals[refusal];
  else if (unopened) reason = UNANSWERED;
  const status = useAuthStore((state) => state.status);
  const attempt = useAuthStore((state) => state.signingInAttempt);
  const device = useAuthDeviceProgress(authService);
  const link = useAuthLinkLoginProgress(authService);
  const error = useAuthServiceError(authService);
  const verdict = useLinkLoginDeepLinkOutcomeStore((state) => state.notice);
  const [notice, setNotice] = useState<CodeNotice | null>(null);
  const [scanning, setScanning] = useState(false);
  const [typing, setTyping] = useState(false);
  // A stored sign-in that did not open brings the person here to read why.
  const [covered, setCovered] = useState(reason === null);
  const uncover = useCallback(() => setCovered(false), []);
  const mark = useRef<ComponentRef<typeof View>>(null);
  const [markTop, setMarkTop] = useState<number | null>(null);

  const busy = status === "signing-in";
  const linking = busy && (attempt === "link" || link !== null);
  const cancelable = useCancelable(busy);
  const markSize = Math.min(Math.max(width * 0.2, 72), 96);

  // The computer has the code now, and this screen shows what to compare.
  if (typing && link !== null) setTyping(false);

  const said = busy ? null : (notice ?? verdict);
  let message: string | null = null;
  if (said !== null) message = codeNotice(said);
  else if (error !== null && !busy) message = signInError(error);
  useEffect(() => {
    if (message !== null) haptic("error");
  }, [message]);
  useEffect(() => {
    if (stored === "unanswered") haptic("error");
  }, [stored]);

  function redeem(code: string) {
    setNotice(null);
    authService.clearLastError();
    void redeemLinkCode(code);
  }
  function scanned(result: ScanResult) {
    setScanning(false);
    switch (result.kind) {
      case "canceled":
        return;
      case "manual":
        setTyping(true);
        return;
      case "failed":
        setNotice("camera-failed");
        setTyping(true);
        return;
      case "scanned": {
        const read = readLinkCode(result.text);
        if (read.kind === "code") redeem(read.code);
        else {
          recordStep("Sign-in", `the scanned text was refused: ${read.kind}`);
          setNotice(read.kind);
        }
      }
    }
  }
  function forgetNotice() {
    setNotice(null);
    useLinkLoginDeepLinkOutcomeStore.getState().clear();
  }
  function open(show: (open: boolean) => void) {
    forgetNotice();
    show(true);
  }

  return (
    <View style={styles.page}>
      <PhotoBloom />
      <ScrollView
        alwaysBounceVertical={false}
        accessibilityElementsHidden={covered}
        importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + 24,
            paddingBottom: insets.bottom + 4,
            paddingLeft: Math.max(insets.left, 24),
            paddingRight: Math.max(insets.right, 24),
          },
        ]}
      >
        <View style={[styles.hero, { minHeight: height * 0.3 }]}>
          <View
            ref={mark}
            onLayout={() =>
              mark.current?.measureInWindow((_x, y) => setMarkTop(y))
            }
          >
            <BrandMark size={markSize} />
          </View>
          <AppText
            kind="largeTitle"
            accessibilityRole="header"
            maxFontSizeMultiplier={1.4}
            style={styles.title}
          >
            Welcome to Traycer
          </AppText>
          {reason !== null && (
            <View>
              <Copy kind="subhead" color={quiet} style={styles.center}>
                {reason}
              </Copy>
              {message === null && (
                <CopyDetails problem={reason} color={quiet} />
              )}
            </View>
          )}
        </View>
        <View style={styles.actions}>
          {message !== null && !typing && (
            <View>
              <AppText
                kind="subhead"
                accessibilityRole="alert"
                style={styles.error}
              >
                {message}
              </AppText>
              <CopyDetails problem={message} color={quiet} />
            </View>
          )}
          {device !== null ? (
            <BrowserApproval progress={device} />
          ) : linking && !typing ? (
            <LinkApproval progress={link} />
          ) : (
            <>
              {unopened && (
                <AuthButton
                  label="Try again"
                  symbol="arrow.clockwise"
                  prominent
                  busy={stored === "checking"}
                  disabled={busy}
                  onPress={() => {
                    forgetNotice();
                    checkAgain();
                  }}
                />
              )}
              <AuthButton
                label="Scan QR code"
                symbol="qrcode.viewfinder"
                prominent={!unopened}
                busy={false}
                disabled={busy}
                onPress={() => open(setScanning)}
              />
              <AuthButton
                label="Enter code manually"
                symbol={null}
                prominent={false}
                busy={false}
                disabled={busy}
                onPress={() => open(setTyping)}
              />
              <AuthButton
                label={
                  error === AUTH_ERROR_ACCOUNT_UNAVAILABLE
                    ? "Sign in with a different account"
                    : "Sign in"
                }
                symbol={null}
                prominent={false}
                busy={busy}
                disabled={false}
                onPress={() => {
                  open(() => undefined);
                  void authService.signIn();
                }}
              />
              {busy && (
                <>
                  <TextButton
                    label="Taking too long? Retry"
                    onPress={() => void authService.signIn()}
                  />
                  <CopyDetails problem="Starting sign-in" color={quiet} />
                </>
              )}
            </>
          )}
          {cancelable && (
            <TextButton
              label="Cancel"
              onPress={() => void authService.signOut()}
            />
          )}
        </View>
        <View style={styles.foot}>
          {!busy && (
            <TextButton label="Try a sample workspace" onPress={openSample} />
          )}
          <AppText kind="caption" style={styles.version}>
            {getClientAppVersionLabel()}
          </AppText>
        </View>
      </ScrollView>
      {covered && (
        <BrandSplash size={markSize} top={markTop} onDone={uncover} />
      )}
      {scanning && <QrScanner onExit={scanned} />}
      {typing && (
        <CodeSheet
          busy={busy}
          notice={said}
          onEdit={forgetNotice}
          onClose={() => setTyping(false)}
          onSubmit={redeem}
        />
      )}
      <Toasts />
    </View>
  );
}

/**
 * Whether the running attempt can be called off. To the service that is a sign
 * out, which also deletes a stored sign-in, so it is offered only without one.
 */
function useCancelable(busy: boolean): boolean {
  const [cancelable, setCancelable] = useState(false);
  useEffect(() => {
    if (!busy) return;
    let live = true;
    void runnerHost.tokenStore.get().then(
      (stored) => {
        if (live) setCancelable(stored === null);
      },
      () => undefined,
    );
    return () => {
      live = false;
      setCancelable(false);
    };
  }, [busy]);
  return cancelable;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: ground },
  content: { flexGrow: 1, alignItems: "center", gap: 24 },
  hero: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
    maxWidth: 420,
  },
  title: { color: paper, textAlign: "center" },
  center: { textAlign: "center" },
  actions: { width: "100%", maxWidth: 420, gap: 12 },
  error: { color: "#ff9f9a", textAlign: "center" },
  foot: { alignItems: "center", minHeight: 64, justifyContent: "flex-end" },
  version: { color: "rgba(255,255,255,.5)", fontVariant: ["tabular-nums"] },
});
