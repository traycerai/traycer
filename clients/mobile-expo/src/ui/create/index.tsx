import { readFirstName } from "../../../../gui-app/src/components/home/read-first-name";
import Svg, { Path } from "react-native-svg";
import { DraftControl, type TaskDrafts } from "./taskDrafts";
import { landingPrompt } from "../../../../gui-app/src/components/home/landing-prompt";
import Feather from "@expo/vector-icons/Feather";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import type { Chat, ComputerClient, Task } from "../../client";
import {
  Action,
  common,
  Loading,
  useAppearance,
  useStartPage,
} from "../appearance";
import {
  addChat,
  CreateRefused,
  factoryChoices,
  markFactory,
  startTask,
  type Created,
} from "./creation";
import type { Folder } from "./folders";
import { Mentions } from "./mentions";
import { ModelControls } from "./models";
import { Row, Section } from "./sheet";
import { Workspaces } from "./workspaces";

interface CreateProps {
  draft: TaskDrafts;
  changeDraft: (value: TaskDrafts) => void;
  switchHost: () => void;
  computer: ComputerClient;
  kind: "task" | "factory" | "bot" | "worker";
  task: Task | null;
  onCreated: (task: Task, chat: Chat | null, initialMessage: string) => void;
  onCancel: () => void;
}

export function CreatePage(props: CreateProps) {
  const { kind, task, computer } = props;
  const key = JSON.stringify([
    computer.remote?.hostId,
    computer.remote?.userId,
    kind,
    task?.id,
  ]);
  if (kind === "bot" || kind === "worker") {
    if (!task)
      return (
        <View style={common.center}>
          <Action label="Choose a task" onPress={props.onCancel} />
        </View>
      );
    return <NewChat key={key} {...props} task={task} kind={kind} />;
  }
  return <Landing key={key} {...props} kind={kind} />;
}

function NewChat({
  computer,
  task,
  kind,
  onCreated,
  onCancel,
}: CreateProps & { task: Task; kind: "bot" | "worker" }) {
  const { colors } = useAppearance();
  const [bots, setBots] = useState<readonly Chat[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [parent, setParent] = useState<Chat | null>(null);
  const [error, setError] = useState("");
  const [id] = useState(() => globalThis.crypto.randomUUID());
  const taskId = task.id;
  const done = useRef({ onCreated, task });
  useEffect(() => {
    done.current = { onCreated, task };
  }, [onCreated, task]);
  useEffect(() => {
    let current = true;
    // Defer the write past effect replay. A retry reuses the host's
    // idempotent chat id even if the first response was lost.
    void Promise.resolve()
      .then(async () => {
        if (!current) return;
        if (kind === "worker" && !parent) {
          const chats = await computer.chats(taskId);
          if (current)
            setBots(
              chats.filter(
                (c) => c.kind === "bot" && !c.archived && !c.remoteHostId,
              ),
            );
          return;
        }
        const chat = await addChat(
          computer.remote,
          taskId,
          parent?.id ?? null,
          id,
        );
        if (current) done.current.onCreated(done.current.task, chat, "");
      })
      .catch((reason) => {
        if (current)
          setError(
            reason instanceof CreateRefused
              ? reason.message
              : kind === "worker" && !parent
                ? "Couldn’t load bots."
                : `Couldn’t add the ${kind}.`,
          );
      });
    return () => {
      current = false;
    };
  }, [attempt, computer, id, kind, parent, taskId]);
  if (error)
    return (
      <View style={common.center}>
        <Text
          accessibilityRole="alert"
          style={[common.body, { color: colors.error }]}
        >
          {error}
        </Text>
        <Action
          label="Try again"
          onPress={() => {
            setError("");
            setAttempt((n) => n + 1);
          }}
        />
        <Action label="Cancel" onPress={onCancel} />
      </View>
    );
  if (kind === "bot" || parent || !bots)
    return (
      <Loading
        label={
          kind === "bot"
            ? "Adding bot…"
            : parent
              ? "Adding worker…"
              : "Loading bots…"
        }
      />
    );
  return (
    <ScrollView contentContainerStyle={{ padding: 12 }}>
      <Section>Choose a bot</Section>
      {bots.map((bot) => (
        <Row
          key={bot.id}
          label={bot.title}
          icon="cpu"
          onPress={() => setParent(bot)}
        />
      ))}
      {!bots.length && (
        <Text style={{ color: colors.muted, padding: 12 }}>
          Add a bot to this task first.
        </Text>
      )}
      <Action label="Cancel" onPress={onCancel} />
    </ScrollView>
  );
}

function greeting() {
  const hour = new Date().getHours();
  if (hour < 5 || hour >= 22) return "Burning the midnight oil";
  if (hour < 12) return "Good morning";
  return hour < 17 ? "Good afternoon" : "Good evening";
}

function Landing({
  draft,
  changeDraft,
  switchHost,
  computer,
  kind,
  onCreated,
  onCancel,
}: CreateProps & { kind: "task" | "factory" }) {
  const { colors } = useAppearance();
  const { height, width } = useWindowDimensions();
  const { greeting: showGreeting, history: showHistory } = useStartPage();
  const centered = !showGreeting && !showHistory;
  const [salutation] = useState(greeting);
  const [viewport, setViewport] = useState(0);
  const [name, setName] = useState("");
  const [factoryText, setFactoryText] = useState("");
  const [folders, setFolders] = useState<Folder[]>([]);
  const [settings, setSettings] = useState<ChatRunSettings | null>(null);
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [partial, setPartial] = useState<Created | null>(null);
  const [mention, setMention] = useState<"@" | "/" | "attach" | null>(null);
  const [focused, setFocused] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const active = useRef(false);
  const sending = useRef(false);
  const factory = kind === "factory";
  const text = factory ? factoryText : draft.text;
  function setText(next: string | ((old: string) => string)) {
    const value = typeof next === "function" ? next(text) : next;
    if (factory) setFactoryText(value);
    else changeDraft({ ...draft, text: value });
  }
  const short = width > height && height < 560;
  useEffect(() => {
    active.current = true;
    let current = true;
    if (computer.remote !== null && computer.accountReads) {
      void computer.accountReads.user().then(
        ({ user }) => {
          if (current) setName(readFirstName(user.name ?? "") ?? "");
        },
        () => undefined,
      );
    }
    return () => {
      active.current = false;
      current = false;
    };
  }, [computer]);
  function open(result: Created) {
    onCreated(result.task, result.chat, result.initialMessage);
  }
  async function send(message: string) {
    if (!message.trim() || sending.current) return;
    if (!settings) {
      setFailed("Select a model to send.");
      return;
    }
    sending.current = true;
    setBusy(true);
    setFailed("");
    input.current?.blur();
    let result: Created;
    try {
      result = await startTask(
        computer.remote,
        kind,
        message,
        settings,
        folders.map((f) => f.intent),
      );
    } catch (error) {
      if (active.current)
        setFailed(
          error instanceof CreateRefused
            ? error.message
            : "Couldn’t confirm creation. Check history before trying again.",
        );
      return;
    } finally {
      sending.current = false;
      setBusy(false);
    }
    if (!active.current) return;
    if (result.factoryPending || result.deliveryUnconfirmed) setPartial(result);
    else open(result);
  }
  async function retryFactory(result: Created) {
    if (!computer.remote || sending.current) return;
    sending.current = true;
    setBusy(true);
    const marked = await markFactory(computer.remote, result.task.id);
    sending.current = false;
    setBusy(false);
    if (!active.current || !marked) return;
    const next: Created = {
      ...result,
      task: { ...result.task, kind: "factory" },
      factoryPending: false,
    };
    if (next.deliveryUnconfirmed) setPartial(next);
    else open(next);
  }
  if (partial)
    return (
      <View style={common.center}>
        {partial.deliveryUnconfirmed && (
          <Text style={[common.body, { color: colors.error }]}>
            Delivery unconfirmed. Check the chat before sending again.
          </Text>
        )}
        {partial.factoryPending && (
          <>
            <Text style={[common.body, { color: colors.error }]}>
              Your task was created, but it couldn’t be made a factory.
            </Text>
            {busy ? (
              <ActivityIndicator color={colors.primary} />
            ) : (
              <Action
                label="Try again"
                onPress={() => void retryFactory(partial)}
              />
            )}
          </>
        )}
        {!busy && <Action label="Open chat" onPress={() => open(partial)} />}
      </View>
    );
  function choose(label: string) {
    if (label === "Something else") {
      setOther(true);
      input.current?.focus();
    } else if (text.trim() && text.trim() !== label) {
      setText(text + " " + label);
      input.current?.focus();
    } else {
      setText(label);
      void send(label);
    }
  }
  const placeholder = other
    ? "Describe what you want done"
    : factory
      ? "Ask anything, @tag files/folder, or use / to show available commands"
      : "Ask Traycer anything. @ mention for context";
  const disabled = busy || !text.trim() || !settings;
  const composer = (
    <View style={styles.composer}>
      {!factory && (
        <View style={styles.ideaSlot}>
          {!text && !busy && (
            <Pressable
              accessibilityRole="button"
              hitSlop={{ top: 9, bottom: 7 }}
              style={({ pressed }) => [
                styles.badge,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.selected,
                },
                pressed && common.pressed,
              ]}
              onPress={() => {
                setText("/factory-onboarding lets build a factory for");
                input.current?.focus();
              }}
            >
              <Svg width={14} height={14} viewBox="0 0 24 24">
                <Path
                  d="M3 21V4Q3 3 4 3H7Q8 3 8 4V13L15 9V13L22 9V20Q22 21 21 21ZM7 17H8M12 17H13M17 17H18"
                  stroke={colors.text}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  fill="none"
                />
              </Svg>
              <Text
                style={{
                  color: colors.text,
                  fontSize: 12,
                  fontFamily: "Figtree_500Medium",
                }}
              >
                Start a factory
              </Text>
            </Pressable>
          )}
        </View>
      )}
      {!!failed && (
        <Text
          style={{ color: colors.error, marginBottom: 8 }}
          accessibilityRole="alert"
        >
          {failed}
        </Text>
      )}
      <View
        style={[
          styles.box,
          {
            borderColor: focused ? colors.muted : colors.border,
            backgroundColor: colors.surface,
          },
        ]}
      >
        <TextInput
          ref={input}
          multiline
          editable={!busy}
          accessibilityLabel="Message"
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          style={[
            styles.input,
            {
              color: colors.text,
              fontFamily: "Figtree_400Regular",
              maxHeight: Math.min(height * 0.3, 240),
            },
          ]}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          value={text}
          onChangeText={(value) => {
            if (value === "/" && !text) setMention("/");
            if (value === text + "@" && (!text || /\s$/.test(text)))
              setMention("@");
            setText(value);
            setFailed("");
          }}
        />
        <View style={styles.toolbar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Attach"
            onPress={() => setMention("attach")}
            disabled={busy}
            style={styles.circle}
            hitSlop={4}
          >
            <Feather name="paperclip" size={16} color={colors.muted} />
          </Pressable>
          <ModelControls
            input={input}
            computer={computer}
            settings={settings}
            onChange={(next) => {
              setSettings(next);
              setFailed("");
            }}
            disabled={busy}
            directory={folders[0]?.intent.workspacePath ?? null}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send"
            accessibilityState={{ disabled, busy }}
            hitSlop={5}
            disabled={disabled}
            onPress={() => void send(text)}
            style={({ pressed }) => [
              styles.circle,
              { backgroundColor: disabled ? colors.selected : colors.text },
              pressed && common.pressed,
            ]}
          >
            {busy ? (
              <ActivityIndicator color={colors.muted} />
            ) : (
              <Feather
                name="arrow-up"
                size={18}
                color={disabled ? colors.muted : colors.background}
              />
            )}
          </Pressable>
        </View>
        {!factory && (
          <DraftControl draft={draft} update={changeDraft} disabled={busy} />
        )}
      </View>
      <Workspaces
        switchHost={switchHost}
        computer={computer}
        folders={folders}
        onChange={setFolders}
        disabled={busy}
      />
      {mention && (
        <Mentions
          trigger={mention}
          remote={computer.remote}
          folders={folders}
          settings={settings}
          close={() => setMention(null)}
          insert={(ref) => {
            setMention(null);
            setText(
              (old) =>
                (mention === "attach"
                  ? old
                    ? old + " "
                    : ""
                  : old.slice(0, -1)) +
                ref +
                " ",
            );
            input.current?.focus();
          }}
        />
      )}
    </View>
  );
  return (
    <KeyboardAvoidingView
      style={common.fill}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      {factory ? (
        <View style={[styles.column, common.fill]}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            style={common.fill}
            contentContainerStyle={styles.factory}
          >
            <FactoryIntro
              name={name}
              onChoose={choose}
              other={other}
              busy={busy}
            />
          </ScrollView>
          {composer}
        </View>
      ) : (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onLayout={(event) => setViewport(event.nativeEvent.layout.height)}
          contentContainerStyle={[
            styles.column,
            { flexGrow: 1, paddingTop: 12 },
          ]}
        >
          {!short && !centered && (
            <View
              style={[
                styles.hero,
                !showGreeting && { opacity: 0 },
                { minHeight: Math.max(108, (viewport - 12) / 2.4) },
              ]}
            >
              {showGreeting && (
                <>
                  <Text
                    accessibilityRole="header"
                    style={[styles.greeting, { color: colors.text }]}
                  >
                    {salutation}
                    {name ? ", " + name : ""}
                  </Text>
                  <Text
                    style={{
                      fontSize: 16,
                      lineHeight: 24,
                      fontFamily: "Figtree_400Regular",
                      textAlign: "center",
                      color: colors.muted,
                    }}
                  >
                    {landingPrompt()}
                    {folders[0] ? (
                      <>
                        {" "}
                        in{" "}
                        <Text style={{ color: colors.text }}>
                          {folders[0].label}
                        </Text>
                      </>
                    ) : null}
                  </Text>
                </>
              )}
            </View>
          )}
          <View
            style={{
              flexGrow: 1,
              justifyContent: centered ? "center" : "flex-start",
            }}
          >
            {composer}
            {showHistory && (
              <Pressable
                accessibilityRole="button"
                style={[common.action, { marginTop: "auto", paddingTop: 16 }]}
                onPress={onCancel}
              >
                <Text style={{ fontSize: 13, color: colors.muted }}>
                  View history
                </Text>
              </Pressable>
            )}
          </View>
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

function FactoryIntro({
  name,
  onChoose,
  other,
  busy,
}: {
  name: string;
  onChoose: (text: string) => void;
  other: boolean;
  busy: boolean;
}) {
  const { colors } = useAppearance();
  const [opened] = useState(() =>
    new Date().toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }),
  );
  const outline = { borderColor: colors.border };
  return (
    <>
      <View
        style={[
          styles.badge,
          outline,
          { alignSelf: "center", marginBottom: 6 },
        ]}
      >
        <Feather name="layers" size={17} color={colors.text} />
        <Text style={{ fontSize: 15, fontWeight: "500", color: colors.text }}>
          New factory
        </Text>
      </View>
      <Text style={{ fontSize: 12, color: colors.muted, textAlign: "center" }}>
        Today {opened}
      </Text>
      <View style={[styles.bubble, outline]}>
        <Text style={{ color: colors.text, fontSize: 16, lineHeight: 23 }}>
          Hey{name ? " " + name : ""}, a factory keeps doing one job for you and
          your team, without anyone starting it each time. Let's set up what
          this one does.
        </Text>
      </View>
      <View style={[styles.bubble, outline, { paddingHorizontal: 12 }]}>
        <Text style={[styles.question, { color: colors.text }]}>
          What should this factory keep doing?
        </Text>
        {[...factoryChoices.map((item) => item.label), "Something else"].map(
          (label, index) => {
            const custom = index === factoryChoices.length;
            return (
              <Pressable
                key={label}
                accessibilityRole="button"
                disabled={busy}
                accessibilityState={{ selected: custom && other }}
                onPress={() => onChoose(label)}
                style={({ pressed }) => [
                  styles.choice,
                  (pressed || (custom && other)) && {
                    backgroundColor: colors.selected,
                  },
                ]}
              >
                <View style={[styles.key, outline]}>
                  <Text style={{ fontSize: 12, color: colors.muted }}>
                    {String.fromCharCode(65 + index)}
                  </Text>
                </View>
                <Text
                  style={{
                    color: custom ? colors.muted : colors.text,
                    fontSize: 15,
                    flexShrink: 1,
                  }}
                >
                  {label}
                </Text>
              </Pressable>
            );
          },
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  column: {
    width: "100%",
    maxWidth: 768,
    alignSelf: "center",
    paddingHorizontal: 16,
  },
  hero: {
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 12,
    paddingTop: 12,
    paddingBottom: 24,
  },
  greeting: {
    fontSize: 40,
    lineHeight: 44,
    textAlign: "center",
    fontFamily: "Figtree_500Medium",
    letterSpacing: -0.7,
  },
  factory: { paddingTop: 22, gap: 18, paddingBottom: 24 },
  badge: {
    borderWidth: 1,
    borderRadius: 22,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 7,
    paddingHorizontal: 10,
    minHeight: 24,
  },
  bubble: {
    borderWidth: 1,
    borderRadius: 28,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  question: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
    paddingHorizontal: 6,
    paddingBottom: 8,
    paddingTop: 3,
  },
  choice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 44,
    borderRadius: 14,
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  key: {
    justifyContent: "center",
    alignItems: "center",
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
  },
  composer: { gap: 6, paddingBottom: 4 },
  ideaSlot: { height: 30 },
  box: { borderWidth: 1, borderRadius: 10 },
  input: {
    fontSize: 14,
    lineHeight: 20,
    minHeight: 54,
    paddingHorizontal: 16,
    paddingTop: 15,
    paddingBottom: 8,
    textAlignVertical: "top",
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingTop: 4,
    paddingBottom: 10,
  },
  circle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
});
