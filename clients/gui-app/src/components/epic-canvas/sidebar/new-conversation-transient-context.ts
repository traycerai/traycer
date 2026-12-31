import { createContext, use, useState } from "react";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "@/components/chat/composer/picker/composer-picker-store";

export interface NewConversationTransientState {
  readonly pickerStore: ComposerPickerStore;
}

/**
 * NewConversationModalHost creates a picker for each opening and provides
 * it to the body through the portal. A handoff can keep the body mounted
 * after the dialog closes. The draft store holds the caret separately.
 * Without a provider, the hook uses a local store.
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
