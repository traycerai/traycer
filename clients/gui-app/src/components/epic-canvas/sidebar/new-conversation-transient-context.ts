import { createContext, use, useState } from "react";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "@/components/chat/composer/picker/composer-picker-store";

export interface NewConversationTransientState {
  readonly pickerStore: ComposerPickerStore;
}

/**
 * Keep the picker on `NewConversationModalDialog`. Losing pane focus unmounts
 * the body to avoid hiding and scroll-locking the focused partner. The draft
 * store holds the caret separately. Outside the dialog, a null context makes
 * the hook use a component-local store.
 */
export const NewConversationTransientContext =
  createContext<NewConversationTransientState | null>(null);

export function useNewConversationTransient(): NewConversationTransientState {
  const provided = use(NewConversationTransientContext);
  const [local] = useState<NewConversationTransientState>(() => ({
    pickerStore: createComposerPickerStore(),
  }));
  return provided ?? local;
}
