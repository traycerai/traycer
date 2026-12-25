import { LinearGradient } from "expo-linear-gradient";
import { memo, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  externalSenderName,
  omittedSlackFileNames,
  slackSenderName,
} from "@/components/chat/external-sender-label";
import { sentMessageParts } from "@/components/chat/sent-message-parts";
import { composerClipboardPlainText } from "@/lib/composer/composer-clipboard";
import { mentionChipLabel } from "@/lib/composer/mentions/attachments";
import { chatNoun } from "@/lib/display-title";
import { omitImageAtomsByHash } from "@/lib/composer/image-atoms";
import {
  isUnstoredLocalSend,
  WAITING_STATUS_LABEL,
  type ChatMessage,
} from "@/stores/composer/chat-store";
import {
  quoteAuthor,
  quoteFirstLine,
  quoteTarget,
  replyQuoteOf,
  TEAMMATE,
} from "../../quote";
import type { ChatAttachment } from "../../../../client";
import { AppText } from "../../../parts";
import { titleKind } from "../../composer/access";
import { useWaitingOffer } from "../../composer/waiting";
import { foundPieces, useFindSearch } from "../../markdown/find";
import { PictureSet } from "../../pictures/set";
import { PersonName, useBeside, writerPerson } from "../authors";
import { ReactionMarks } from "../cards";
import { useSession } from "../cards/session";
import { ChatImage } from "../ChatImage";
import { useTranscript } from "../context";
import { SETTING_UP_LABEL } from "../delivery";
import type { PersonItem } from "../items";
import { useOpen } from "../work/store";
import { Annotation } from "./Annotation";
import { Bubble, useBubbleColor } from "./Bubble";
import { useInk } from "./ink";
import { Marked, MentionWord, PersonContent } from "./PersonContent";
import { pictureNumbers } from "./picture-numbers";
import { QuoteStrip } from "./QuoteStrip";
import { ThreadChips } from "./ThreadChips";

/** Twelve lines. A message is only cut when that hides a good deal of it. */
const CLAMP = 288;
const SLACK = 144;

/** Who wrote a person's message, for this reader; `null` for the reader. */
export function writerOf(message: ChatMessage): string | null {
  if (message.externalMessage !== undefined)
    return externalSenderName(message.externalMessage.sender);
  if (message.slackMessage !== undefined)
    return slackSenderName(message.slackMessage);
  const { senderUserId, senderLabel } = message;
  if (senderUserId === undefined) return null;
  // Somebody no longer in the task is only known by their id.
  return senderLabel === null || senderLabel === senderUserId
    ? TEAMMATE
    : senderLabel;
}

/** The message as its bubble shows it, and as copying it gives. */
export function personText(message: ChatMessage): string {
  return message.structuredContent === null
    ? message.content
    : composerClipboardPlainText(message.structuredContent);
}

export const PersonRow = memo(function PersonRow({
  item,
}: {
  item: PersonItem;
}) {
  const { message } = item;
  const { chat, hold, goTo } = useTranscript();
  const writer = writerOf(message);
  const side = writer === null ? "sent" : "received";
  const ink = useInk(side);

  /** The crops of what the person marked show with the marks. */
  const crops = useMemo(
    () =>
      new Set(
        (message.browserAnnotations ?? []).flatMap(({ imageHash }) =>
          imageHash === null ? [] : [imageHash],
        ),
      ),
    [message],
  );
  const content = useMemo(
    () =>
      message.structuredContent === null
        ? null
        : omitImageAtomsByHash(message.structuredContent, crops),
    [crops, message],
  );
  const quote = useMemo(
    () => replyQuoteOf(content, chat.title),
    [chat.title, content],
  );
  const text = useMemo(() => personText(message), [message]);
  const body = quote?.rest ?? content;
  const hasWords =
    body === null
      ? message.content.trim() !== ""
      : composerClipboardPlainText(body).trim() !== "" || hasFiles(message);
  const numbers = useMemo(
    () => (body === null ? null : pictureNumbers(body)),
    [body],
  );
  const images = useMemo(
    () => picturesOf(message.attachments, crops),
    [crops, message],
  );
  const annotations = message.browserAnnotations ?? [];
  const target = quote === null ? null : quoteTarget(quote);
  const status = message.statusLabel;
  const settingUp = status === SETTING_UP_LABEL;
  const badge = message.steerBadge?.status;
  const joined = item.joinTop;
  const beside = useBeside(item);

  const onHold = (pageY: number) =>
    hold({
      message,
      segment: null,
      author: writer ?? "You",
      text,
      at: item.at,
      reactTo: null,
      pageY,
    });

  return (
    <Bubble
      id={item.key}
      side={side}
      at={item.at}
      joinTop={joined}
      joinBottom={item.joinBottom}
      faded={status !== null && status !== WAITING_STATUS_LABEL && !settingUp}
      label={
        images.length === 0 && annotations.length === 0
          ? `${writer ?? "You"}, ${text}`
          : null
      }
      onHold={onHold}
      above={
        <>
          {writer !== null && !joined && (
            <PersonName
              person={writerPerson(message, writer)}
              from={message.slackMessage === undefined ? null : "Slack"}
              beside={beside}
            />
          )}
          {(badge === "requested" || badge === "steering") && (
            <AppText kind="caption" tone="muted" style={styles.writer}>
              {badge === "requested" ? "Steer requested" : "Steering"}
            </AppText>
          )}
          {images.length > 0 && (
            <View style={[styles.images, side === "sent" && styles.imagesEnd]}>
              <PictureSet value={images}>
                {images.map((image, index) => (
                  <View key={`${index}:${image.hash ?? ""}`}>
                    <ChatImage
                      hash={image.hash ?? null}
                      uri={image.uri ?? null}
                      name={
                        numbers === null
                          ? image.name
                          : `Image#${index + 1}: ${image.name}`
                      }
                      fit="cover"
                      style={images.length === 1 ? styles.single : styles.thumb}
                    />
                    {numbers !== null && (
                      <View
                        pointerEvents="none"
                        importantForAccessibility="no-hide-descendants"
                        accessibilityElementsHidden
                        style={styles.number}
                      >
                        <AppText
                          kind="caption"
                          weight="600"
                          style={styles.digit}
                        >
                          {index + 1}
                        </AppText>
                      </View>
                    )}
                  </View>
                ))}
              </PictureSet>
            </View>
          )}
        </>
      }
      under={
        <>
          {status === WAITING_STATUS_LABEL ? (
            <Waiting
              queueItemId={message.waitingForTurn?.queueItemId ?? null}
            />
          ) : (
            status !== null && (
              <AppText kind="caption" tone="muted" style={styles.writer}>
                {settingUp ? SETTING_UP_LABEL : "Sending…"}
              </AppText>
            )
          )}
          {!isUnstoredLocalSend(message) && (
            <ReactionMarks message={message} segment={null} />
          )}
          <ThreadChips anchorId={message.id} side={side} />
        </>
      }
      bare={!hasWords && quote === null && annotations.length === 0}
    >
      {quote !== null && (
        <View style={styles.quote}>
          <QuoteStrip
            author={quoteAuthor(quote, undefined, writer === null)}
            text={quoteFirstLine(quote)}
            ground={side}
            onPress={target === null ? null : () => goTo(target)}
            onRemove={null}
          />
        </View>
      )}
      {annotations.map((annotation) => (
        <Annotation
          key={annotation.annotationId}
          annotation={annotation}
          ink={ink}
        />
      ))}
      {hasWords && (
        <Clamped
          id={item.key}
          side={side}
          color={ink.quiet}
          long={text.length > 640 || text.split("\n", 20).length > 19}
        >
          {body === null ? (
            <PlainWords message={message} color={ink.text} />
          ) : (
            <PersonContent content={body} side={side} numbers={numbers} />
          )}
        </Clamped>
      )}
      {message.slackMessage !== undefined &&
        message.slackMessage.omitted.length > 0 && (
          <AppText kind="footnote" tone="muted">
            Not carried: {omittedSlackFileNames(message.slackMessage)}
          </AppText>
        )}
    </Bubble>
  );
});

/** A tap sends the message into the turn that runs, when that is possible. */
function Waiting({ queueItemId }: { queueItemId: string | null }) {
  const { chat } = useTranscript();
  const offer = useWaitingOffer(
    useSession(),
    queueItemId,
    chatNoun(titleKind(chat)),
  );
  const word = (
    <AppText kind="caption" tone="muted" style={styles.writer}>
      Waiting
    </AppText>
  );
  if (offer === null) return word;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={offer.label}
      accessibilityState={{ disabled: offer.pending }}
      disabled={offer.pending}
      hitSlop={{ top: 6, bottom: 16, left: 24, right: 12 }}
      onPress={offer.open}
      style={({ pressed }) => (pressed || offer.pending) && styles.pressed}
    >
      {word}
    </Pressable>
  );
}

function picturesOf(
  attachments: ChatMessage["attachments"],
  crops: ReadonlySet<string>,
): readonly ChatAttachment[] {
  return attachments.flatMap((entry): ChatAttachment[] =>
    entry.kind !== "image" || (entry.hash !== null && crops.has(entry.hash))
      ? []
      : [
          {
            name: entry.name ?? "Image",
            image: true,
            ...(entry.hash === null ? {} : { hash: entry.hash }),
            ...(entry.dataUrl === null ? {} : { uri: entry.dataUrl }),
          },
        ],
  );
}

function hasFiles(message: ChatMessage): boolean {
  const { structuredContent } = message;
  return (
    structuredContent !== null &&
    /"(?:fileAttachment|externalUnavailableAttachment)"/.test(
      JSON.stringify(structuredContent),
    )
  );
}

function PlainWords({
  message,
  color,
}: {
  message: ChatMessage;
  color: string;
}) {
  const search = useFindSearch();
  const parts = useMemo(
    () => sentMessageParts(message.content.trim(), message.attachments),
    [message],
  );
  const pieces = foundPieces(
    parts.map((part) =>
      part.kind === "text" ? part.text : mentionChipLabel(part.mention),
    ),
    search,
  );
  return (
    <Text dynamicTypeRamp="body" style={[styles.body, { color }]}>
      {parts.map((part, index) =>
        part.kind === "text" ? (
          <Marked
            key={index}
            text={part.text}
            pieces={pieces?.[index] ?? null}
          />
        ) : (
          <MentionWord
            key={index}
            mention={part.mention}
            pieces={pieces?.[index] ?? null}
          />
        ),
      )}
    </Text>
  );
}

/** Long messages show their start until the person asks for the rest. */
function Clamped({
  id,
  side,
  color,
  long,
  children,
}: {
  id: string;
  side: "sent" | "received";
  color: string;
  /** The guess before the text is laid out, so the row starts at its height. */
  long: boolean;
  children: React.ReactNode;
}) {
  const [open, toggle] = useOpen(`person:${id}`);
  const [tall, setTall] = useState(long);
  const ground = useBubbleColor(side);
  const clamped = tall && !open;
  return (
    <View>
      <View style={clamped ? styles.clamped : undefined}>
        <View
          onLayout={({ nativeEvent }) =>
            setTall(nativeEvent.layout.height > CLAMP + SLACK)
          }
        >
          {children}
        </View>
        {clamped && (
          <LinearGradient
            pointerEvents="none"
            colors={[`${ground}00`, ground]}
            style={styles.fade}
          />
        )}
      </View>
      {tall && (
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={toggle}
          style={styles.more}
        >
          <AppText kind="subhead" weight="600" style={{ color }}>
            {open ? "Show less" : "Show more"}
          </AppText>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  writer: { marginHorizontal: 6 },
  pressed: { opacity: 0.5 },
  images: { flexDirection: "row", flexWrap: "wrap", gap: 5, maxWidth: "86%" },
  imagesEnd: { justifyContent: "flex-end" },
  single: { width: 216, height: 216, borderRadius: 18 },
  thumb: { width: 104, height: 104 },
  number: {
    position: "absolute",
    right: 5,
    bottom: 5,
    minWidth: 20,
    height: 20,
    paddingHorizontal: 5,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#000000a6",
  },
  digit: { color: "#ffffff" },
  quote: { marginBottom: 7, marginHorizontal: -5 },
  body: { fontSize: 17, lineHeight: 24 },
  clamped: { maxHeight: CLAMP, overflow: "hidden" },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 52 },
  more: { paddingTop: 6 },
});
