import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import {
  clearPrestartHosts,
  installPrestartHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import {
  FakePrestartClient,
  type FakePrestartSession,
} from "@/lib/epics/__tests__/new-chat-prestart-fixtures";

import { useNewConversationPrestart } from "../use-new-conversation-prestart";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";

const EPIC_ID = "epic-1";
const HOST_ID = "host-a";

type PrestartInput = Parameters<typeof useNewConversationPrestart>[0];

const pins = { held: 0 };
let client = new FakePrestartClient("modal-client");

function workspaceOf(
  folders: ReadonlyArray<string>,
): LandingDraftWorkspaceSnapshot {
  return { folders, folderInfoByPath: {}, primaryPath: null };
}

function inputFor(
  toolbarStore: ComposerToolbarStore,
  overrides: Partial<PrestartInput>,
): PrestartInput {
  return {
    epicId: EPIC_ID,
    hostId: HOST_ID,
    hasSubmittableContent: true,
    stagedSurfaceKey: null,
    toolbarStore,
    workspace: workspaceOf(["/repo/a"]),
    workspaceSeed: null,
    stagedIntent: null,
    workspaceSeedSettled: true,
    ...overrides,
  };
}

function Harness(props: {
  readonly input: PrestartInput;
  readonly onNoteEdit: (noteEdit: () => void) => void;
}) {
  const { onNoteEdit } = props;
  const prestart = useNewConversationPrestart(props.input);
  const { noteEdit } = prestart;
  useEffect(() => {
    onNoteEdit(noteEdit);
  }, [noteEdit, onNoteEdit]);
  return prestart.connection;
}

function mountPrestart(initial: PrestartInput) {
  let noteEdit: (() => void) | null = null;
  const onNoteEdit = (next: () => void): void => {
    noteEdit = next;
  };
  const view = render(<Harness input={initial} onNoteEdit={onNoteEdit} />);
  return {
    edit: () => {
      if (noteEdit === null) throw new Error("not mounted");
      const note = noteEdit;
      act(() => {
        note();
      });
    },
    update: (input: PrestartInput) => {
      view.rerender(<Harness input={input} onNoteEdit={onNoteEdit} />);
    },
  };
}

function onlyLive(): FakePrestartSession {
  const live = client.live;
  if (live.length !== 1) {
    throw new Error(`expected one live stream, got ${live.length}`);
  }
  return live[0];
}

function newToolbarStore(): ComposerToolbarStore {
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "modal-prestart-test",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "sonnet",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: HOST_ID,
  });
}

beforeEach(() => {
  pins.held = 0;
  client = new FakePrestartClient("modal-client");
  installPrestartHost(HOST_ID, client, pins);
});

afterEach(() => {
  cleanup();
  closeAllNewChatPrestarts();
  clearPrestartHosts();
});

describe("the modal's early agent while the workspace seed loads", () => {
  it("opens nothing until the seed has settled", () => {
    const store = newToolbarStore();
    const prestart = mountPrestart(
      inputFor(store, { workspaceSeedSettled: false }),
    );
    prestart.edit();
    expect(client.sessions).toHaveLength(0);

    prestart.update(inputFor(store, { workspaceSeedSettled: true }));

    expect(onlyLive().params.epicId).toBe(EPIC_ID);
  });

  it("leaves the stream as it is while the latest chat's binding loads, and replaces it for a real workspace change once it lands", () => {
    const store = newToolbarStore();
    const prestart = mountPrestart(inputFor(store, {}));
    prestart.edit();
    const first = onlyLive();

    // The task's latest chat changed: its binding is loading, so the seed
    // reads as absent and the workspace falls back to nothing.
    prestart.update(
      inputFor(store, {
        workspaceSeedSettled: false,
        workspace: workspaceOf([]),
      }),
    );
    expect(onlyLive()).toBe(first);
    expect(client.sessions).toHaveLength(1);

    // The binding landed: the workspace it names is not the one the stream
    // was started for.
    prestart.update(
      inputFor(store, {
        workspaceSeedSettled: true,
        workspace: workspaceOf(["/repo/b"]),
      }),
    );

    expect(first.closed).toBe(true);
    const second = onlyLive();
    expect(second.params.chatId).not.toBe(first.params.chatId);
  });

  it("keeps the stream when the binding lands on the workspace it was started for", () => {
    const store = newToolbarStore();
    const prestart = mountPrestart(inputFor(store, {}));
    prestart.edit();
    const first = onlyLive();

    prestart.update(
      inputFor(store, {
        workspaceSeedSettled: false,
        workspace: workspaceOf([]),
      }),
    );
    prestart.update(inputFor(store, { workspaceSeedSettled: true }));

    expect(onlyLive()).toBe(first);
    expect(client.sessions).toHaveLength(1);
  });
});

describe("the modal's early agent while the picked agent downloads", () => {
  it("opens nothing on typing, and opens once the download ends with no further typing", () => {
    const store = newToolbarStore();
    store.setState({ pickDownloading: true });
    const prestart = mountPrestart(inputFor(store, {}));
    prestart.edit();
    expect(client.sessions).toHaveLength(0);

    act(() => {
      store.setState({ pickDownloading: false });
    });

    expect(onlyLive().params.epicId).toBe(EPIC_ID);
  });
});
