import { createContext, use, type ReactNode } from "react";
import { Linking } from "react-native";
import { NavigatorContext, type Navigator } from "../../shell/navigator";
import type { ListItem, Mention, Picture } from "./types";

/**
 * What the screen around a text does with the things in it. Without one, web
 * links open in the phone's browser and paths read as plain text.
 */
export interface MarkdownHost {
  /** A web or mail address. */
  readonly openLink: (href: string) => void;
  /** A path as it was written: absolute, or relative to the text's folder. */
  readonly openFile: ((path: string, line: number | null) => void) | null;
  readonly openMention: ((mention: Mention) => void) | null;
  /**
   * The current title of what is named, or `null` when nothing is known by
   * that id. An id nobody knows is shown as it was written.
   */
  readonly title: (mention: Mention) => string | null;
  /** `null` uses the built-in full-screen viewer. */
  readonly openPicture: ((picture: Picture) => void) | null;
  /**
   * Draws a picture only the screen can find, such as a file on the chat's
   * computer. `undefined` leaves it to the built-in picture.
   */
  readonly renderPicture: ((picture: Picture) => ReactNode | undefined) | null;
  /** The comment thread behind highlighted words was tapped. */
  readonly openThread?: ((threadId: string) => void) | null;
  /** Ticks or clears a task. `item` is the very object that was drawn. */
  readonly setChecked?: ((item: ListItem, checked: boolean) => void) | null;
}

export function openInBrowser(href: string) {
  void Linking.openURL(href).catch(() => undefined);
}

const ALONE: MarkdownHost = {
  openLink: openInBrowser,
  openFile: null,
  openMention: null,
  title: () => null,
  openPicture: null,
  renderPicture: null,
};

const HostContext = createContext<MarkdownHost | null>(null);
/**
 * Says what the things in a text do. `useLinkHost` makes one for the usual
 * case. Keep `value` the same object until something in it changes.
 */
export const MarkdownHostProvider = HostContext.Provider;

const simple = new WeakMap<Navigator, MarkdownHost>();

/** Anywhere in the signed-in app, chats and tasks can at least be opened. */
function simpleHost(navigator: Navigator): MarkdownHost {
  const known = simple.get(navigator);
  if (known) return known;
  const host: MarkdownHost = {
    ...ALONE,
    openMention: (mention) => {
      if (mention.kind === "chat")
        navigator.openChatId(
          { id: mention.taskId, title: "" },
          mention.chatId,
          null,
        );
      else if (mention.kind === "task" || mention.kind === "artifact")
        navigator.openTask({ id: mention.taskId, title: "" });
    },
  };
  simple.set(navigator, host);
  return host;
}

export function useMarkdownHost(): MarkdownHost {
  const given = use(HostContext);
  const navigator = use(NavigatorContext);
  return given ?? (navigator ? simpleHost(navigator) : ALONE);
}
