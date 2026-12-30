import { ChatPictureFailureContext } from "./chat-picture-failure";
import { Fragment, useState, type ReactElement } from "react";
import { useChatAttachmentScope } from "../chat-attachment-scope-context";
import {
  useChatRowSendRecord,
  useChatRowTurnId,
} from "../chat-row-turn-context";
import type { ImageGenerationResult } from "@traycer/protocol/persistence/epic/content-blocks";

interface Picture {
  readonly hash: string;
  readonly children: ReactElement;
}
interface Gallery {
  readonly owner: string;
  readonly pictures: readonly Picture[];
}
interface Slot {
  readonly next: Picture;
  readonly status: "waiting" | "painted" | "failed";
  readonly cover: Picture | null;
}

export function ChatPicture(props: Picture): ReactElement {
  return <ChatPictures owner="markdown" pictures={[props]} />;
}

export function ToolPictures(props: {
  readonly sourceMessageId?: string;
  readonly id: string;
  readonly results: readonly ImageGenerationResult[];
  readonly children: (
    result: ImageGenerationResult,
    index: number,
  ) => ReactElement;
}): ReactElement {
  const record = useChatRowSendRecord();
  const turn = useChatRowTurnId();
  // Tagged segments can share both a tool ID and the same results array.
  const source = props.sourceMessageId ?? record?.(props.results);
  const owner = JSON.stringify([turn, source, props.id]);
  const counts = new Map<string, number>();
  const pictures = props.results.map((result, index) => {
    const occurrence = counts.get(result.attachmentHash) ?? 0;
    counts.set(result.attachmentHash, occurrence + 1);
    return {
      hash: result.attachmentHash + "-" + occurrence,
      children: props.children(result, index),
    };
  });
  return <ChatPictures owner={owner} pictures={pictures} />;
}

function ChatPictures(props: Gallery): ReactElement {
  const scope = useChatAttachmentScope();
  if (!scope?.client)
    return (
      <>
        {props.pictures.map((p) => (
          <Fragment key={p.hash}>{p.children}</Fragment>
        ))}
      </>
    );
  return (
    <MountedPictures
      key={JSON.stringify([scope.hostId, scope.epicId, scope.chatId])}
      {...props}
    />
  );
}

// Claim every surviving hash first, including those that move. Only a
// picture that actually left this block may cover an incoming replacement.
function reconcile(
  previous: readonly Slot[],
  next: readonly Picture[],
  sameOwner: boolean,
): Slot[] {
  // A metadata refresh cannot reassign a waiting picture's cover.
  if (
    sameOwner &&
    previous.length === next.length &&
    previous.every((slot, i) => slot.next.hash === next[i].hash)
  ) {
    return previous.map((slot, i) => ({ ...slot, next: next[i] }));
  }
  const wanted = new Set(next.map((p) => p.hash));
  const status = new Map<string, Slot["status"]>();
  const spare: Picture[] = [];
  for (const slot of previous) {
    status.set(slot.next.hash, slot.status);
    const painted = slot.status === "painted" ? slot.next : slot.cover;
    if (!painted) continue;
    if (wanted.has(painted.hash)) status.set(painted.hash, "painted");
    else if (sameOwner) spare.push(painted);
  }
  let replacement = 0;
  return next.map((picture) => {
    const current = status.get(picture.hash) ?? "waiting";
    return {
      next: picture,
      status: current,
      cover: current === "waiting" ? (spare[replacement++] ?? null) : null,
    };
  });
}

function MountedPictures(props: Gallery): ReactElement {
  const [state, setState] = useState(() => ({
    input: props,
    slots: reconcile([], props.pictures, false),
  }));
  if (
    state.input.pictures !== props.pictures ||
    state.input.owner !== props.owner
  ) {
    setState({
      input: props,
      slots: reconcile(
        state.slots,
        props.pictures,
        state.input.owner === props.owner,
      ),
    });
  }
  function settle(hash: string, success: boolean): void {
    setState((current) => ({
      ...current,
      slots: current.slots.map((slot) =>
        slot.next.hash === hash && (success || slot.status === "waiting")
          ? {
              next: slot.next,
              status: success ? "painted" : "failed",
              cover: null,
            }
          : slot,
      ),
    }));
  }
  async function reveal(image: HTMLImageElement, hash: string): Promise<void> {
    try {
      await image.decode();
    } catch {
      if (image.isConnected) settle(hash, false);
      return;
    }
    if (image.isConnected) settle(hash, true);
  }
  function layer(
    picture: Picture,
    state: "covered" | Slot["status"],
  ): ReactElement {
    const hidden = state === "covered";
    const waiting = hidden || state === "waiting";
    return (
      <span
        key={picture.hash}
        className={hidden ? "hidden" : "contents"}
        onErrorCapture={(event) => {
          if (
            waiting &&
            event.target instanceof HTMLImageElement &&
            !event.target.hasAttribute("aria-hidden")
          )
            settle(picture.hash, false);
        }}
        onLoadCapture={(event) => {
          const image = event.target;
          if (
            state === "painted" ||
            !(image instanceof HTMLImageElement) ||
            image.hasAttribute("aria-hidden")
          )
            return;
          if (hidden) void reveal(image, picture.hash);
          else settle(picture.hash, true);
        }}
      >
        <ChatPictureFailureContext
          value={waiting ? () => settle(picture.hash, false) : null}
        >
          {picture.children}
        </ChatPictureFailureContext>
      </span>
    );
  }
  return (
    <>
      {state.slots.flatMap(({ next, cover, status }) =>
        cover
          ? [layer(cover, "painted"), layer(next, "covered")]
          : [layer(next, status)],
      )}
    </>
  );
}
