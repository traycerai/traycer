import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import type { ChatComposerSubmitSource } from "@/lib/chats/resolve-steer-submit";
import { selectedModelRejectsImageAttachments } from "@/lib/composer/chat-run-settings";
import { containsPendingFileAttachment } from "@/lib/composer/file-attachments";
import { containsImageAtoms } from "@/lib/composer/image-atoms";
import {
  buildSubmittedChatJSONContent,
  mentionAttrsFromAttachment,
} from "@/lib/composer/tiptap-json-content";
import type { MentionAttachment } from "@/lib/composer/types";
import { useRegionShown } from "@/lib/layout-overrides";
import type { ComputerClient } from "../../../client";
import { hasImage } from "../../../native/clipboard";
import { onCommandReturn } from "../../../native/keys";
import { useAppearance } from "../../appearance";
import { AppText, haptic, MenuButton, Symbol, toast } from "../../parts";
import type { MenuItem } from "../../shell/bar";
import { Surface } from "../Chrome";
import { useModelOption, type Run } from "../pickers/run";
import { RunBanners } from "../pickers/RunBanners";
import { canFocus } from "../header/detailed";
import { ViewEye } from "../header/ViewEye";
import { RunControls } from "../pickers/RunControls";
import { useTranscript } from "../segments/context";
import { useSendBlock } from "../pickers/account-gate";
import {
  attach,
  pastedImage,
  type Picked,
  pickFiles,
  pickPhotos,
  resumeUploads,
  takePhoto,
} from "./attach";
import { AttachmentStrip } from "./AttachmentStrip";
import { type CommandSource, knownCommands, loadCommands } from "./commands";
import { useVoice, useVoiceOffered, VoiceBar } from "./Dictation";
import { documentIsEmpty, type DraftReply } from "./document";
import { QuoteStrip } from "../segments/rows/QuoteStrip";
import { draftPort, pictureHome } from "./draft-port";
import { Field } from "./field";
import { type InputHandle, MessageInput, usePromptText } from "./MessageInput";
import { ImageMissing, withChatImages } from "./uploads";
import { WordMenu } from "./WordMenu";

export interface ComposerFolder {
  readonly root: string;
  readonly name: string;
}

export interface ComposerMessage {
  /** The document to send. */
  readonly content: JsonContent;
  /** The document as typed, to put back if the send is refused. */
  readonly typed: JsonContent;
  readonly settings: ChatRunSettings;
  /** What sent it. Command-Return can steer where Send waits its turn. */
  readonly source: ChatComposerSubmitSource;
}

/** A run the person can stop from the field. */
export interface ComposerTurn {
  /** It is already stopping, or this person may not stop it. */
  readonly locked: boolean;
  readonly onStop: () => void;
}

export interface ComposerHandle {
  /** The document as typed. */
  readonly read: () => JsonContent;
  /** Whether it holds nothing, a reply or an attachment included. */
  readonly isEmpty: () => boolean;
  readonly focus: () => void;
  readonly blur: () => void;
  /** Puts words at the caret. */
  readonly insertText: (text: string) => void;
  readonly replaceText: (text: string) => void;
  readonly reply: (reply: DraftReply) => void;
  /** Adds a mention after the last word. */
  readonly mention: (mention: MentionAttachment) => void;
  /** Puts a whole message in the field, in place of what is there. */
  readonly restore: (content: JsonContent) => void;
  /** Opens `content` for editing, while the draft waits. */
  readonly edit: (
    content: JsonContent,
    /** The message as its chat has it, with the pictures that came along. */
    original: JsonContent,
    imagesOnly: boolean,
  ) => void;
  /** Shows the draft again. */
  readonly endEdit: () => void;
  /** Makes the edited words the draft, over what the draft held. */
  readonly keepEdit: () => void;
  /** Sends what is in the field, as the send button does. */
  readonly submit: (source: ChatComposerSubmitSource) => void;
}

export interface ComposerProps {
  /** `dock` is one line until it is used. `page` is always open. */
  readonly variant: "page" | "dock";
  readonly handle: Ref<ComposerHandle>;
  readonly computer: ComputerClient;
  /** Null for a new task. */
  readonly taskId: string | null;
  readonly taskTitle: string;
  /** Null before the chat exists. */
  readonly chatId: string | null;
  readonly draftKey: string;
  readonly placeholder: string;
  readonly folders: readonly ComposerFolder[];
  readonly run: Run;
  /** Why nothing can be sent now, in words for the person. */
  readonly blocked: string | null;
  readonly turn: ComposerTurn | null;
  /** What a side chat here is called, or null where none can be started. */
  readonly sideChats: ChatTitleKind | null;
  /** The receiver finds pictures it already holds by their hash. */
  readonly picturesByHash: boolean;
  /**
   * Files stay on the phone, because the computer that gets the message isn't
   * up yet. Whoever sends the message brings them along.
   */
  readonly filesWait: boolean;
  /** True once the message was taken, which empties the field. */
  readonly onSubmit: (message: ComposerMessage) => boolean | Promise<boolean>;
  readonly onFocus: (() => void) | null;
  /** Over the field, whatever it shows. */
  readonly above: ReactNode;
  /** Directly over the field, only while it is open. */
  readonly context: ReactNode;
  /** More rows of the attach menu. */
  readonly menu: readonly MenuItem[];
}

/** The one message field of the app: chats, new bots and workers, new tasks. */
export function Composer(props: ComposerProps) {
  return <Message key={props.draftKey} {...props} />;
}

const nothing = () => undefined;
const BUTTON = 36;

function Message(props: ComposerProps) {
  const {
    variant,
    handle,
    computer,
    taskId,
    taskTitle,
    chatId,
    draftKey,
    placeholder,
    folders,
    run,
    blocked,
    turn,
    sideChats,
    picturesByHash,
    filesWait,
    onSubmit,
    onFocus,
    above,
    context,
    menu,
  } = props;
  const { colors, dark } = useAppearance();
  const { width, height } = useWindowDimensions();
  const prompt = usePromptText();
  const { oneLine } = prompt;
  const { remote } = computer;
  const [field] = useState(() => new Field(draftKey, draftPort(draftKey)));
  useEffect(() => field.mount(), [field]);
  const [lost, setLost] = useState<ReadonlySet<string>>(() => new Set());
  const heldBy = useRef<string | null>(null);
  useEffect(() => {
    if (remote === null || filesWait) return;
    const moved = heldBy.current !== null && heldBy.current !== remote.hostId;
    heldBy.current = remote.hostId;
    setLost(resumeUploads(field, remote, moved));
  }, [field, remote, filesWait]);

  const input = useRef<InputHandle>(null);
  const [focused, setFocused] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [sending, setSending] = useState(false);
  const voice = useVoice(field);
  const voiceOffered = useVoiceOffered();
  const micShown = useRegionShown("mic");
  const open = variant === "page" || focused || sheet || voice.phase !== null;
  const submittable = useSyncExternalStore(
    field.subscribe,
    () => field.submittable,
  );

  const sendNow = useRef<(source: ChatComposerSubmitSource) => void>(nothing);
  useImperativeHandle(
    handle,
    () => ({
      read: () => field.content(),
      isEmpty: () => documentIsEmpty(field.read()),
      focus: () => input.current?.focus(),
      blur: () => input.current?.blur(),
      insertText: (text) => field.insertText(text),
      replaceText: (text) => field.replaceText(text),
      reply(reply) {
        field.reply(reply);
        input.current?.focus();
      },
      mention(mention) {
        field.append({
          type: "mention",
          attrs: mentionAttrsFromAttachment(mention),
        });
        input.current?.focus();
      },
      restore: (content) => field.restore(content),
      edit: (content, original, imagesOnly) =>
        field.borrow(content, original, imagesOnly),
      endEdit: () => field.giveBack(),
      keepEdit: () => field.keepBorrowed(),
      submit: (source) => sendNow.current(source),
    }),
    [field],
  );

  const roots = useMemo(() => folders.map((folder) => folder.root), [folders]);
  const commandsNow = useCallback((): CommandSource | null => {
    const settings = run.read();
    return remote === null || settings === null
      ? null
      : { remote, settings, roots, sideChats };
  }, [remote, run, roots, sideChats]);
  const [commands, setCommands] = useState<CommandSource | null>(null);
  useEffect(() => {
    if (!focused) return;
    const source = commandsNow();
    setCommands(source);
    if (source !== null) loadCommands(source);
  }, [focused, commandsNow]);

  // Height. Everything a drag changes stays on the UI thread.
  const landscape = height < 560 && width > height;
  const compact = Math.max(
    oneLine,
    landscape ? 56 : Math.min(240, height * 0.3),
  );
  const keyboard = useReanimatedKeyboardAnimation();
  const measured = useSharedValue(oneLine);
  const from = useSharedValue(oneLine);
  /** The height the person dragged the field to, or 0 for its own. */
  const grown = useSharedValue(0);
  const [contentHeight, setContentHeight] = useState(0);
  const overflow = contentHeight > compact + 1;
  const box = useAnimatedStyle(() => {
    const ceiling = Math.max(compact, (height + keyboard.height.get()) * 0.5);
    const chosen = Math.min(grown.get(), ceiling);
    return chosen > 0
      ? { minHeight: chosen, maxHeight: chosen }
      : { minHeight: oneLine, maxHeight: open ? compact : oneLine };
  }, [compact, height, oneLine, open]);
  const focusField = useCallback(() => input.current?.focus(), []);
  const collapse = useCallback(() => {
    input.current?.blur();
    Keyboard.dismiss();
  }, []);
  const tick = useCallback(() => haptic("selection"), []);
  const onActivate = () => {
    "worklet";
    from.set(measured.get());
    scheduleOnRN(tick);
  };
  const onUpdate = (event: { readonly translationY: number }) => {
    "worklet";
    grown.set(Math.max(oneLine, from.get() - event.translationY));
  };
  const onDeactivate = (event: { readonly translationY: number }) => {
    "worklet";
    if (grown.get() <= oneLine + 6) {
      grown.set(0);
      if (event.translationY > 0) scheduleOnRN(collapse);
      return;
    }
    if (!open) scheduleOnRN(focusField);
  };
  const handleDrag = usePanGesture({
    enabled: !landscape,
    activeOffsetY: [-8, 8],
    failOffsetX: [-24, 24],
    maxPointers: 1,
    onActivate,
    onUpdate,
    onDeactivate,
  });
  // Text taller than the field scrolls under the finger, so only the handle
  // resizes it then.
  const fieldDrag = usePanGesture({
    enabled: !landscape && !(open && overflow),
    activeOffsetY: [-8, 8],
    failOffsetX: [-24, 24],
    maxPointers: 1,
    onActivate,
    onUpdate,
    onDeactivate,
  });

  const model = useModelOption(run);
  const sendBlock = useSendBlock(run);
  const attachments = useSyncExternalStore(
    field.subscribe,
    () => field.read().attachments,
  );
  const carried = useMemo(
    (): JsonContent => ({ type: "doc", content: [...attachments] }),
    [attachments],
  );
  const refusal =
    blocked ??
    sendBlock?.reason ??
    (!filesWait && containsPendingFileAttachment(carried)
      ? lost.size
        ? "A file didn’t finish uploading. Remove it and attach it again."
        : "Wait for the file to finish uploading."
      : containsImageAtoms(carried) &&
          selectedModelRejectsImageAttachments(model)
        ? "Attached images are not supported by the selected model. Remove images or switch models."
        : null);

  async function send(source: ChatComposerSubmitSource) {
    if (sending || !field.submittable) return;
    if (refusal !== null) return toast({ message: refusal, tone: "error" });
    const settings = run.read();
    if (settings === null)
      return toast({
        message: "The agent’s model is loading. Try again in a moment.",
        tone: "error",
      });
    const typed = field.content();
    const commands = commandsNow();
    setSending(true);
    try {
      const whole = await withChatImages(
        typed,
        remote,
        picturesByHash,
        field.keptImages,
        pictureHome(field.key),
      );
      const taken = await onSubmit({
        content: buildSubmittedChatJSONContent(
          whole,
          commands === null ? null : knownCommands(commands),
        ),
        typed,
        settings,
        source,
      });
      if (!taken) return;
      haptic("tap");
      grown.set(0);
      field.clear();
      Keyboard.dismiss();
    } catch (error) {
      toast({
        message:
          error instanceof ImageMissing
            ? error.message
            : "Couldn’t send. Your message is still here. Try again.",
        tone: "error",
      });
    } finally {
      setSending(false);
    }
  }

  useLayoutEffect(() => {
    sendNow.current = (source) => void send(source);
  });
  // The keys are the whole app's, so only the field in use answers them.
  useEffect(
    () =>
      focused ? onCommandReturn(() => sendNow.current("mod-enter")) : undefined,
    [focused],
  );

  const add = useCallback(
    (pick: () => Promise<readonly Picked[]>) => {
      setSheet(true);
      void pick()
        .then((items) => attach(field, remote, items, filesWait))
        .catch(() =>
          toast({ message: "Couldn’t open that. Try again.", tone: "error" }),
        )
        .finally(() => setSheet(false));
    },
    [field, remote, filesWait],
  );

  // An account that can't run says so in its own banner, over the field.
  const held =
    open && submittable && !sending && sendBlock === null ? refusal : null;
  const showSend = turn === null || submittable || sending;
  const buttons = (showSend ? 1 : 0) + (turn === null ? 0 : 1);
  const word = (character: string) => () => {
    const { text } = field.read();
    const { start } = field.selection;
    const spaced = start === 0 || /\s$/.test(text.slice(0, start));
    field.insertText((spaced ? "" : " ") + character);
    input.current?.focus();
  };
  return (
    <View pointerEvents="box-none">
      {above}
      {remote !== null && focused && (
        <WordMenu
          field={field}
          commands={commands}
          mentions={{ computer, remote, taskId, taskTitle, chatId, roots }}
          maxHeight={Math.max(180, height * 0.3)}
        />
      )}
      <RunBanners run={run} />
      {open && context}
      <Surface style={styles.field}>
        <GestureDetector gesture={fieldDrag}>
          <View>
            <ReplyStrip field={field} />
            <AttachmentStrip
              field={field}
              remote={filesWait ? null : remote}
              lost={lost}
            />
            <Animated.View
              style={box}
              onLayout={({ nativeEvent }) =>
                measured.set(nativeEvent.layout.height)
              }
            >
              <MessageInput
                ref={input}
                field={field}
                text={prompt}
                label="Message"
                placeholder={placeholder}
                editable={!sending && voice.phase === null}
                expanded={open}
                scrolls={overflow}
                sideRoom={{ left: 53, right: 12 + buttons * 44 }}
                onFocus={() => {
                  setFocused(true);
                  onFocus?.();
                }}
                onBlur={() => {
                  setFocused(false);
                  grown.set(withTiming(0, { duration: 180 }));
                }}
                onContentHeight={setContentHeight}
              />
            </Animated.View>
          </View>
        </GestureDetector>
        {open && !landscape && (
          <GestureDetector gesture={handleDrag}>
            <View
              style={styles.handle}
              accessible
              accessibilityLabel="Message field size"
              accessibilityRole="adjustable"
              accessibilityActions={[
                { name: "increment" },
                { name: "decrement" },
              ]}
              onAccessibilityAction={({ nativeEvent }) =>
                grown.set(
                  withTiming(
                    nativeEvent.actionName === "increment" ? height * 0.5 : 0,
                    { duration: 200 },
                  ),
                )
              }
            >
              <View style={[styles.grip, { backgroundColor: colors.muted }]} />
            </View>
          </GestureDetector>
        )}
        {held !== null && (
          <AppText
            kind="footnote"
            tone="muted"
            accessibilityLiveRegion="polite"
            style={styles.held}
          >
            {held}
          </AppText>
        )}
        <View
          style={[styles.toolbar, !open && styles.overlay]}
          pointerEvents="box-none"
        >
          {voice.phase !== null ? (
            <VoiceBar voice={voice} />
          ) : (
            <>
              <AttachButton
                disabled={sending}
                onAdd={add}
                more={[
                  {
                    title: "Mention",
                    symbol: "at",
                    onPress: word("@"),
                  },
                  ...(remote === null
                    ? []
                    : [
                        {
                          title: "Commands and Skills",
                          symbol: "slash.circle" as const,
                          onPress: word("/"),
                        },
                      ]),
                  ...menu,
                ]}
              />
              <View style={styles.space} pointerEvents="box-none">
                <View style={!open && styles.hidden} pointerEvents="box-none">
                  <RunControls
                    run={run}
                    disabled={sending}
                    turnActive={turn !== null}
                    onSheet={setSheet}
                  />
                </View>
              </View>
              {variant === "dock" && open && <FieldEye />}
              {voiceOffered && micShown && open && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Start voice input"
                  disabled={sending}
                  hitSlop={4}
                  onPress={voice.start}
                  style={styles.round}
                >
                  <Symbol name="mic" size={18} color={colors.text} />
                </Pressable>
              )}
              {turn !== null && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Stop"
                  accessibilityState={{ disabled: turn.locked }}
                  disabled={turn.locked}
                  hitSlop={4}
                  onPress={turn.onStop}
                  style={[
                    styles.round,
                    { backgroundColor: colors.text },
                    turn.locked && styles.off,
                  ]}
                >
                  <Symbol
                    name="stop.fill"
                    size={13}
                    color={colors.background}
                  />
                </Pressable>
              )}
              {showSend && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={sending ? "Sending" : "Send message"}
                  accessibilityState={{
                    disabled: !submittable || refusal !== null,
                    busy: sending,
                  }}
                  accessibilityHint={refusal ?? undefined}
                  disabled={!submittable || sending}
                  hitSlop={4}
                  onPress={() => void send("enter")}
                  style={({ pressed }) => [
                    styles.round,
                    {
                      backgroundColor:
                        !submittable || refusal !== null
                          ? dark
                            ? "#464649"
                            : "#d1d1d6"
                          : "#0879ec",
                    },
                    pressed && styles.pressed,
                  ]}
                >
                  {sending ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Symbol
                      name="arrow.up"
                      size={17}
                      weight="semibold"
                      color="#ffffff"
                    />
                  )}
                </Pressable>
              )}
            </>
          )}
        </View>
      </Surface>
    </View>
  );
}

/** Switches a bot or a thread between its two views. */
function FieldEye() {
  const { chat } = useTranscript();
  return canFocus(chat) ? <ViewEye chat={chat} /> : null;
}

function AttachButton({
  disabled,
  onAdd,
  more,
}: {
  disabled: boolean;
  onAdd: (pick: () => Promise<readonly Picked[]>) => void;
  more: readonly MenuItem[];
}) {
  const { colors } = useAppearance();
  const attaches = useRegionShown("attachImage");
  const [pastes, setPastes] = useState(false);
  useEffect(() => {
    if (!attaches) return;
    const look = () => void hasImage().then(setPastes, () => setPastes(false));
    look();
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") look();
    });
    return () => listener.remove();
  }, [attaches]);
  const sources: MenuItem[] = [
    {
      title: "Photo Library",
      symbol: "photo.on.rectangle",
      onPress: () => onAdd(pickPhotos),
    },
    {
      title: "Take Photo",
      symbol: "camera",
      onPress: () => onAdd(takePhoto),
    },
    {
      title: "Choose Files",
      symbol: "folder",
      onPress: () => onAdd(pickFiles),
    },
    ...(pastes
      ? [
          {
            title: "Paste Image",
            symbol: "doc.on.clipboard" as const,
            onPress: () => onAdd(pastedImage),
          },
        ]
      : []),
  ];
  const items: MenuItem[] = [
    ...(attaches ? sources : []),
    { title: "", inline: true, children: more },
  ];
  const face = (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel="Attach"
      accessibilityState={{ disabled }}
      style={[
        styles.round,
        { backgroundColor: colors.fill },
        disabled && styles.off,
      ]}
    >
      <Symbol name="plus" size={18} weight="medium" color={colors.text} />
    </View>
  );
  return disabled ? face : <MenuButton items={items}>{face}</MenuButton>;
}

export function ReplyStrip({ field }: { field: Field }) {
  const reply = useSyncExternalStore(field.subscribe, () => field.read().reply);
  return (
    reply !== null && (
      <View style={styles.reply}>
        <QuoteStrip
          author={reply.author}
          text={reply.text}
          ground="screen"
          onPress={null}
          onRemove={() => field.reply(null)}
        />
      </View>
    )
  );
}

const styles = StyleSheet.create({
  field: { borderRadius: 26, minHeight: 50 },
  handle: {
    position: "absolute",
    left: "30%",
    right: "30%",
    top: 0,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  grip: { height: 4, width: 36, borderRadius: 2, opacity: 0.5 },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 7,
    paddingBottom: 7,
    minHeight: BUTTON + 7,
  },
  overlay: { position: "absolute", bottom: 0, left: 0, right: 0 },
  space: { flex: 1 },
  round: {
    width: BUTTON,
    height: BUTTON,
    borderRadius: BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.6 },
  off: { opacity: 0.35 },
  hidden: { display: "none" },
  reply: { paddingHorizontal: 9, paddingTop: 14 },
  held: { paddingHorizontal: 16, paddingBottom: 9 },
});
