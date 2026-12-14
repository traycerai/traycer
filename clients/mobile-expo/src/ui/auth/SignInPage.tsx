import {
  type ComponentRef,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Rect } from "react-native-svg";
import { expo } from "../../../app.json";
import type { Account, Client } from "../../client";
import { linkCode, SignInError } from "../../link-login";
import { BrandMark, BrandSplash, ground, PhotoBloom } from "./Brand";
import { DeviceApproval, type DeviceCode } from "./DeviceApproval";
import { QrScanner } from "./QrScanner";

type Attempt = "link" | "browser" | "sample";
interface Props {
  client: Client;
  demo: Client;
  restoreFailed: boolean;
  onOpen: (account: Account, sample: boolean) => void;
}

function clamp(min: number, value: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

function QrIcon() {
  return (
    <Svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="#050505"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Rect x={3} y={3} width={6} height={6} rx={1} />
      <Rect x={15} y={3} width={6} height={6} rx={1} />
      <Rect x={3} y={15} width={6} height={6} rx={1} />
      <Path d="M21 15v-1a1 1 0 0 0-1-1h-3m4 8h.01M12 7v3a2 2 0 0 1-2 2H7m-4 0h.01M12 3h.01M12 16v.01M16 12v.01M16 16h1v1h-1zM12 21h4M21 18h-1a2 2 0 0 0-2 2v1" />
    </Svg>
  );
}

function ManualEntry({
  submit,
  clearError,
}: {
  submit: (code: string) => void;
  clearError: () => void;
}) {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const entry = useRef("");
  const [empty, setEmpty] = useState(true);
  function send() {
    if (!entry.current.trim()) return;
    const text = entry.current;
    entry.current = "";
    input.current?.clear();
    setEmpty(true);
    submit(text);
  }
  return (
    <View style={styles.stack}>
      <Text style={styles.body}>
        On your desktop, open Settings → Link mobile app, then type the code
        shown under the QR.
      </Text>
      <View style={styles.inputRow}>
        <TextInput
          ref={input}
          accessibilityLabel="Link code"
          style={styles.input}
          autoFocus
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          importantForAutofill="no"
          maxLength={512}
          keyboardAppearance="dark"
          placeholder="XXXXX-XXXXX"
          placeholderTextColor="#a1a1a1"
          returnKeyType="go"
          onSubmitEditing={send}
          onChangeText={(value) => {
            entry.current = value;
            setEmpty(!value.trim());
            clearError();
          }}
        />
        <Pressable
          accessibilityRole="button"
          disabled={empty}
          onPress={send}
          style={({ pressed }) => [
            styles.button,
            styles.outline,
            empty && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.label}>Sign in</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function SignInPage({ client, demo, restoreFailed, onOpen }: Props) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const markSize = clamp(60, width * 0.08, 86.4);
  const gutter = clamp(24, width * 0.05, 72);
  const [covered, setCovered] = useState(!restoreFailed);
  const dismissSplash = useCallback(() => setCovered(false), []);
  const [manual, setManual] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [error, setError] = useState(
    restoreFailed ? "Couldn’t restore your session. Sign in again." : "",
  );
  const [approval, setApproval] = useState<DeviceCode | null>(null);
  const [match, setMatch] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const busy = attempt !== null;

  useEffect(
    () => () => {
      pending.current?.abort();
    },
    [],
  );

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setAttempt(null);
    setApproval(null);
    setMatch(null);
    setError("");
  }

  async function openApproval(url: string, controller: AbortController) {
    if (pending.current !== controller || controller.signal.aborted) return;
    setError("");
    try {
      await Linking.openURL(url);
    } catch {
      if (pending.current === controller && !controller.signal.aborted)
        setError("Couldn’t open your browser. Try again.");
    }
  }

  async function start(kind: Attempt, code: string | null) {
    if (pending.current) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setError("");
    setAttempt(kind);
    try {
      let account: Account;
      switch (kind) {
        case "link":
          if (!code || !client.signInWithLinkCode)
            throw new SignInError("Use Sign in to continue in your browser.");
          account = await client.signInWithLinkCode(code, signal, (value) => {
            if (!signal.aborted) setMatch(value);
          });
          break;
        case "sample":
          account = await demo.signIn(() => undefined, signal);
          break;
        case "browser":
          account = await client.signIn((userCode, url, details) => {
            if (signal.aborted) return;
            setApproval({ code: userCode, url, ...details });
            void openApproval(url, controller);
          }, signal);
          break;
      }
      if (!signal.aborted) onOpen(account, kind === "sample");
    } catch (reason) {
      if (!signal.aborted)
        setError(
          reason instanceof SignInError
            ? reason.message
            : kind === "sample"
              ? "Couldn’t open the sample."
              : "Couldn’t sign in. Try again.",
        );
    } finally {
      if (!signal.aborted) {
        pending.current = null;
        setAttempt(null);
        setApproval(null);
        setMatch(null);
      }
    }
  }

  function submit(raw: string) {
    const code = linkCode(raw);
    if (!code) {
      setError(
        "That doesn’t look like a link code. Scan the QR, or copy the code shown under it.",
      );
      return;
    }
    void start("link", code);
  }

  return (
    <View style={styles.page}>
      <PhotoBloom />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        pointerEvents={covered ? "none" : "auto"}
        accessibilityElementsHidden={covered}
        importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[
            styles.content,
            {
              paddingTop: Math.max(insets.top, clamp(64, height * 0.12, 128)),
              paddingBottom: Math.max(
                insets.bottom,
                clamp(80, height * 0.12, 128),
              ),
              paddingLeft: Math.max(insets.left, gutter),
              paddingRight: Math.max(insets.right, gutter),
            },
          ]}
        >
          <View
            style={[
              styles.hero,
              {
                maxWidth: Math.min(width * 0.88, 496),
                gap: clamp(19.2, height * 0.028, 32),
              },
            ]}
          >
            <BrandMark size={markSize} />
            <Text
              accessibilityRole="header"
              style={[
                styles.title,
                {
                  fontSize: clamp(32, width * 0.05, 44),
                  lineHeight: clamp(36, width * 0.055, 48),
                },
              ]}
            >
              Welcome to Traycer
            </Text>
            <View
              style={[
                styles.stack,
                { width: "100%", paddingTop: clamp(5.6, height * 0.012, 12.8) },
              ]}
            >
              {!!error && (
                <Text
                  accessibilityRole="alert"
                  style={[styles.body, styles.error]}
                >
                  {error}
                </Text>
              )}
              {approval ? (
                <DeviceApproval
                  approval={approval}
                  open={() => {
                    if (pending.current)
                      void openApproval(approval.url, pending.current);
                  }}
                  retry={() => {
                    cancel();
                    void start("browser", null);
                  }}
                  cancel={cancel}
                />
              ) : (
                <>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => {
                      Keyboard.dismiss();
                      setError("");
                      setScanning(true);
                    }}
                    style={({ pressed }) => [
                      styles.button,
                      styles.primary,
                      busy && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <QrIcon />
                    <Text style={[styles.label, styles.ink]}>Scan QR code</Text>
                    {attempt === "link" && (
                      <ActivityIndicator color="#050505" size="small" />
                    )}
                  </Pressable>
                  {attempt === "link" ? (
                    <View
                      style={styles.waiting}
                      accessibilityLiveRegion="polite"
                    >
                      {match !== null && (
                        <Text style={styles.body}>
                          Your code: <Text style={styles.match}>{match}</Text>
                        </Text>
                      )}
                      <Text style={styles.body}>
                        Waiting for approval on your computer…
                      </Text>
                      {match !== null && (
                        <Text style={styles.hint}>
                          If your computer asks, it should show this code.
                        </Text>
                      )}
                    </View>
                  ) : manual && !busy ? (
                    <ManualEntry
                      submit={submit}
                      clearError={() => setError("")}
                    />
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => {
                        setError("");
                        setManual(true);
                      }}
                      style={({ pressed }) => [
                        styles.button,
                        styles.outline,
                        busy && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.label}>Enter code manually</Text>
                    </Pressable>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void start("browser", null)}
                    style={({ pressed }) => [
                      styles.button,
                      styles.secondary,
                      busy && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.label}>Sign in</Text>
                    {attempt === "browser" && (
                      <ActivityIndicator size="small" color="white" />
                    )}
                  </Pressable>
                  {busy && (
                    <Pressable
                      accessibilityRole="button"
                      onPress={cancel}
                      style={styles.button}
                    >
                      <Text style={styles.body}>Cancel</Text>
                    </Pressable>
                  )}
                </>
              )}
            </View>
          </View>
        </ScrollView>
        <View
          pointerEvents="box-none"
          style={[
            styles.footer,
            {
              bottom: Math.max(insets.bottom, clamp(16, height * 0.03, 32)),
              left: Math.max(insets.left, 20),
              right: Math.max(insets.right, 20),
            },
          ]}
        >
          {!busy && (
            <Pressable
              accessibilityRole="button"
              hitSlop={12}
              onPress={() => void start("sample", null)}
            >
              <Text style={styles.sample}>Try a sample workspace</Text>
            </Pressable>
          )}
          <Text style={styles.version}>v{expo.version}</Text>
        </View>
      </KeyboardAvoidingView>
      {covered && <BrandSplash size={markSize} onDone={dismissSplash} />}
      {scanning && (
        <QrScanner
          onExit={(result) => {
            setScanning(false);
            if (result.kind === "cancel") return;
            if (result.kind === "scanned") {
              submit(result.data);
              return;
            }
            setManual(true);
            if (result.kind === "denied")
              setError(
                "Camera access is off — enter the code manually, or allow camera access in Settings.",
              );
            if (result.kind === "failed")
              setError(
                "The camera couldn’t be started — enter the code manually.",
              );
          }}
        />
      )}
    </View>
  );
}

const mono = Platform.OS === "ios" ? "Menlo" : "monospace";
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: ground },
  content: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  hero: { width: "100%", alignItems: "center" },
  title: {
    fontFamily: "Figtree_600SemiBold",
    textAlign: "center",
    letterSpacing: -0.8,
    color: "#fff",
    marginBottom: 8,
  },
  stack: { gap: 12 },
  button: {
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 6,
  },
  primary: { backgroundColor: "#f8f7f2" },
  secondary: { backgroundColor: "#262626" },
  outline: {
    backgroundColor: "#171717",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,.15)",
  },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.8 },
  label: {
    fontFamily: "Figtree_500Medium",
    fontSize: 14,
    lineHeight: 20,
    color: "#fafafa",
    textAlign: "center",
  },
  ink: { color: "#050505" },
  body: {
    fontFamily: "Figtree_400Regular",
    color: "rgba(255,255,255,.8)",
    textAlign: "center",
    fontSize: 14,
    lineHeight: 20,
  },
  error: { color: "#ff9393" },
  inputRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  input: {
    flex: 1,
    fontFamily: mono,
    borderRadius: 6,
    backgroundColor: "#171717",
    color: "white",
    borderWidth: 1,
    borderColor: "#525252",
    minHeight: 36,
    paddingHorizontal: 10,
    fontSize: 14,
  },
  waiting: { gap: 4 },
  hint: {
    fontFamily: "Figtree_400Regular",
    fontSize: 12,
    color: "#bbb",
    textAlign: "center",
  },
  match: { fontFamily: mono, fontSize: 22, lineHeight: 28, color: "white" },
  footer: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  version: {
    marginLeft: "auto",
    fontFamily: mono,
    fontWeight: "600",
    color: "rgba(255,255,255,.42)",
    fontSize: 11,
    lineHeight: 14,
  },
  sample: {
    fontFamily: "Figtree_500Medium",
    fontSize: 12,
    lineHeight: 16,
    color: "rgba(255,255,255,.68)",
  },
});
