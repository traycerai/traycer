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
  readonly visible: Picture | null;
}

export function ChatPicture(props: Picture): ReactElement {
  return <ChatPictures owner="markdown" pictures={[props]} />;
}

export function ToolPictures(props: {
  readonly id: string;
  readonly results: readonly ImageGenerationResult[];
  readonly children: (
    result: ImageGenerationResult,
    index: number,
  ) => ReactElement;
}): ReactElement {
  const record = useChatRowSendRecord();
  const turn = useChatRowTurnId();
  const owner = JSON.stringify([turn, record?.(props.results), props.id]);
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
  const wanted = new Set(next.map((p) => p.hash));
  const ready = new Set<string>();
  const spare: Picture[] = [];
  for (const { visible } of previous) {
    if (!visible) continue;
    if (wanted.has(visible.hash)) ready.add(visible.hash);
    else if (sameOwner) spare.push(visible);
  }
  let replacement = 0;
  return next.map((p) => ({
    next: p,
    visible: ready.has(p.hash) ? p : (spare[replacement++] ?? null),
  }));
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
        slot.next.hash === hash
          ? { next: slot.next, visible: success ? slot.next : null }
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
  function layer(picture: Picture, hidden: boolean): ReactElement {
    return (
      <span
        key={picture.hash}
        className={hidden ? "hidden" : "contents"}
        onErrorCapture={() => settle(picture.hash, false)}
        onLoadCapture={(event) => {
          const image = event.target;
          if (!(image instanceof HTMLImageElement)) return;
          if (hidden) void reveal(image, picture.hash);
          else settle(picture.hash, true);
        }}
      >
        <ChatPictureFailureContext
          value={hidden ? () => settle(picture.hash, false) : null}
        >
          {picture.children}
        </ChatPictureFailureContext>
      </span>
    );
  }
  return (
    <>
      {state.slots.flatMap(({ next, visible }) =>
        visible && visible.hash !== next.hash
          ? [layer(visible, false), layer(next, true)]
          : [layer(next, false)],
      )}
    </>
  );
}
