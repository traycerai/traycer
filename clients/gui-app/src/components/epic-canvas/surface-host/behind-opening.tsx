import {
  use,
  useDeferredValue,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { OpeningSessionContext } from "@/components/epic-canvas/renderers/opening-session";
import {
  createLiveChatPace,
  hurryOncePainted,
  LiveChatPaceContext,
} from "@/components/epic-canvas/surface-host/behind-opening-context";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";

const neverChanges = (): (() => void) => () => undefined;
const inOnePiece = (): boolean => true;

/**
 * Mounts a part of the live chat at the pace its opening asks for
 * (`LiveChatPace`). A part whose mount an effect starts needs one of its own:
 * React draws what an effect starts without a break.
 */
export function BehindOpening(props: {
  readonly children: ReactNode;
}): ReactNode {
  const pace = use(LiveChatPaceContext);
  const hurried = useSyncExternalStore(
    pace?.subscribe ?? neverChanges,
    pace?.isHurried ?? inOnePiece,
  );
  const [own] = useState(createLiveChatPace);
  const outpaced = useSyncExternalStore(own.subscribe, own.isHurried);
  const [onStart] = useState(() => hurriesOnceOutpaced(own.hurry));
  const unbroken = hurried || outpaced;
  const reached = useDeferredValue(true, unbroken);
  return unbroken || reached ? (
    <>
      <PartStart onStart={onStart} />
      {props.children}
    </>
  ) : null;
}

type StartListener = (chat: ChatSessionStoreHandle | null) => null;

/** Told each time React starts to build the part, with the opening's chat. */
function PartStart(props: { readonly onStart: StartListener }): ReactNode {
  const chat = use(OpeningSessionContext);
  const [drawn] = useState(() => props.onStart(chat));
  return drawn;
}

/**
 * Hurries a part that another chat's stream keeps from being finished. Every
 * update in the window makes React start the part over with nothing kept. The
 * updates that come with the opening itself end, but a stream's go on: a build
 * that starts with one and is started over by the next takes longer than the
 * time between them, and slices would never be done.
 */
function hurriesOnceOutpaced(hurry: () => void): StartListener {
  let seen: ReadonlySet<unknown> | null = null;
  let startedByStream = false;
  return (chat) => {
    const others = getChatSessionRegistry()
      .listHandles()
      .filter((handle) => handle !== chat)
      .map((handle) => handle.store.getState());
    const before = seen;
    const byStream =
      before !== null && others.some((state) => !before.has(state));
    if (byStream && startedByStream) hurryOncePainted(hurry);
    startedByStream = byStream;
    seen = new Set(others);
    return null;
  };
}
