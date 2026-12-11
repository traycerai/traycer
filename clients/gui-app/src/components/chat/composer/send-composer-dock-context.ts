import {
  use,
  createContext,
  useState,
  type ComponentProps,
  type Ref,
} from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ComposerShellProps } from "@/components/home/composer/composer-shell";
import {
  accountWriteLifetimeCurrent,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import type {
  ComposerPromptEditorHandle,
  ComposerPromptEditorProps,
} from "./composer-prompt-editor";
import type { ChatComposerPlaceholder } from "./chat-composer-editor-props";
import type { ComposerAttachmentDropZone } from "./composer-attachment-drop-zone";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "./picker/composer-picker-store";
import type { SendComposerSlotValues } from "./use-send-composer-slot-contexts";

type DivProps = ComponentProps<"div">;
type Destination = StartupChatTile & { readonly hostId: string };

export interface SendComposerDockSourceLease {
  readonly ownsEditor: (
    draftId: string,
    editor: ComposerPromptEditorHandle,
  ) => boolean;
}

export interface SendComposerDockPlacement {
  readonly id: string;
  readonly sourceDraftId: string;
  readonly lifetime: AccountWriteLifetime;
  readonly destination: Destination | null;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly wrapper: Pick<
    DivProps,
    | "className"
    | "style"
    | "ref"
    | "onFocusCapture"
    | "onPointerDownCapture"
    | "onPointerCancelCapture"
  >;
  readonly anchor?: Pick<DivProps, "className" | "style" | "ref"> | undefined;
  readonly sourceLeaseRef?: Ref<SendComposerDockSourceLease> | undefined;
  readonly onDestinationSlotRemoved?: (() => void) | undefined;
}

type Role = "draft" | "chat";

export interface ShellInput {
  readonly shell: ComposerShellProps;
  readonly editor: Omit<ComposerPromptEditorProps, "ref">;
  readonly editorRef: Ref<ComposerPromptEditorHandle> | undefined;
  readonly chat?: ChatComposerPlaceholder | undefined;
  readonly dropTarget?:
    | Omit<ComponentProps<typeof ComposerAttachmentDropZone>, "children">
    | undefined;
}

export interface Publication extends ShellInput {
  readonly token: object;
  readonly mounted: boolean;
  readonly contexts: SendComposerSlotValues;
}

interface DockState {
  readonly draft: Publication | null;
  readonly chat: Publication | null;
  readonly height: number | undefined;
  readonly applied: object | null;
}

interface DockRecord {
  readonly pickerStore: ComposerPickerStore;
  readonly store: StoreApi<DockState>;
}

function createDockRecord(): DockRecord {
  return {
    pickerStore: createComposerPickerStore(),
    store: createStore<DockState>()(() => ({
      draft: null,
      chat: null,
      height: undefined,
      applied: null,
    })),
  };
}

export interface RegisteredDock {
  readonly placement: SendComposerDockPlacement;
  readonly record: DockRecord;
}

export interface SendComposerDockBinding extends RegisteredDock {
  readonly role: Role;
}

export const DockContext = createContext<readonly RegisteredDock[]>([]);

export function registerDocks(
  placements: readonly SendComposerDockPlacement[],
  previous: readonly RegisteredDock[],
): readonly RegisteredDock[] {
  return placements.map((placement) => {
    const prior = previous.find(
      ({ placement: old }) =>
        old.id === placement.id &&
        old.sourceDraftId === placement.sourceDraftId &&
        old.lifetime.scope === placement.lifetime.scope,
    );
    return { placement, record: prior?.record ?? createDockRecord() };
  });
}

export function useSendDraftComposerDock(
  draftId: string | null,
  pendingCreateId: string | null,
): SendComposerDockBinding | null {
  const resolvedDraftId = draftId ?? pendingCreateId;
  const docks = use(DockContext);
  const found = docks.find(
    ({ placement }) =>
      placement.sourceDraftId === resolvedDraftId &&
      placement.destination === null &&
      accountWriteLifetimeCurrent(placement.lifetime),
  );
  return found === undefined ? null : { ...found, role: "draft" };
}

export function useSendChatComposerDock(
  tile: StartupChatTile | null,
  hostId: string,
): SendComposerDockBinding | null {
  const docks = use(DockContext);
  if (tile === null) return null;
  const found = docks.find(({ placement, record }) => {
    const target = placement.destination;
    return (
      target !== null &&
      target.epicId === tile.epicId &&
      target.viewTabId === tile.viewTabId &&
      target.chatId === tile.chatId &&
      target.tileInstanceId === tile.tileInstanceId &&
      target.hostId === hostId &&
      record.store.getState().draft !== null &&
      accountWriteLifetimeCurrent(placement.lifetime)
    );
  });
  return found === undefined ? null : { ...found, role: "chat" };
}

export function useSendComposerPickerStore(
  binding: SendComposerDockBinding | null,
) {
  const [local] = useState(createComposerPickerStore);
  return binding?.record.pickerStore ?? local;
}
