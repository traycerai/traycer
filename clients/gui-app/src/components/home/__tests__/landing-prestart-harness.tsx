import { useEffect } from "react";
import { act, render, type RenderResult } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import {
  clearPrestartHosts,
  installPrestartHost as installHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import {
  FakePrestartClient,
  type FakePrestartSession,
} from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import {
  TEST_HOST_ID,
  editorHandleForPrompt,
  queryClientWrapper,
  SUBMITTED_PROMPT,
  useTestPlacementTarget,
} from "./use-landing-composer-actions.fixture";

import {
  useLandingComposerActions,
  type LandingComposerActions,
} from "@/components/home/hooks/use-landing-composer-actions";
import { useLandingNewChatPrestart } from "@/components/home/hooks/use-landing-new-chat-prestart";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";

export const PRESTART_SURFACE = "landing:prestart-test";

/** The host's stream client and the transport pins its early agents hold. */
export const prestartHost = {
  client: new FakePrestartClient("landing-client"),
  pins: { held: 0 },
};

/** Gives the landing host a fresh stream client; call before each test. */
export function installPrestartHost(): void {
  prestartHost.client = new FakePrestartClient("landing-client");
  prestartHost.pins.held = 0;
  installHost(TEST_HOST_ID, prestartHost.client, prestartHost.pins);
}

export function removePrestartHost(): void {
  clearPrestartHosts();
}

/** A run toolbar on the same codex model `defaultToolbar()` names. */
export function createPrestartToolbarStore(): ComposerToolbarStore {
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "landing-prestart-test",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "codex",
        modelSlug: "gpt-5-codex",
        profileId: null,
      },
      reasoning: "high",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: TEST_HOST_ID,
  });
}

export interface PrestartHarnessProps {
  readonly draftId: string;
  readonly toolbarStore: ComposerToolbarStore;
  readonly hasSubmittableContent: boolean;
  readonly closed: boolean;
}

interface PrestartHarnessHandle {
  readonly actions: LandingComposerActions;
  readonly noteEdit: () => void;
}

export interface MountedPrestartHarness {
  readonly view: RenderResult;
  readonly queryClient: QueryClient;
  readonly edit: () => void;
  readonly update: (props: PrestartHarnessProps) => void;
  readonly send: (settled: ((dispatched: boolean) => void) | null) => void;
}

/**
 * The Start page's early agent and its Send over the real toolbar store,
 * workspace read and landing actions; only the editor is absent, so the
 * person's edit is `edit()`.
 */
export function mountPrestartHarness(
  initial: PrestartHarnessProps,
): MountedPrestartHarness {
  function PrestartHarness(
    props: PrestartHarnessProps & {
      readonly onHandle: (handle: PrestartHarnessHandle) => void;
    },
  ) {
    const { onHandle } = props;
    const prestart = useLandingNewChatPrestart({
      draftKey: props.draftId,
      hostId: TEST_HOST_ID,
      surfaceKey: PRESTART_SURFACE,
      hasSubmittableContent: props.hasSubmittableContent,
      closed: props.closed,
      toolbarStore: props.toolbarStore,
    });
    const actions = useLandingComposerActions(useTestPlacementTarget());
    const { noteEdit } = prestart;
    useEffect(() => {
      onHandle({ actions, noteEdit });
    }, [actions, noteEdit, onHandle]);
    return prestart.connection;
  }

  let handle: PrestartHarnessHandle | null = null;
  const onHandle = (next: PrestartHarnessHandle): void => {
    handle = next;
  };
  const current = (): PrestartHarnessHandle => {
    if (handle === null) throw new Error("the harness did not mount");
    return handle;
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const Wrapper = queryClientWrapper(queryClient);
  const element = (props: PrestartHarnessProps) => (
    <Wrapper>
      <PrestartHarness {...props} onHandle={onHandle} />
    </Wrapper>
  );
  const view = render(element(initial));
  let latest = initial;
  return {
    view,
    queryClient,
    edit: () => {
      act(() => {
        current().noteEdit();
      });
    },
    update: (props) => {
      latest = props;
      view.rerender(element(props));
    },
    send: (settled) => {
      act(() => {
        current().actions.submit({
          draftId: latest.draftId,
          editor: editorHandleForPrompt(SUBMITTED_PROMPT),
          slashCatalog: null,
          owner: null,
          teamSandboxHarnessBlocked: false,
          settled,
          toolbar: {
            ...latest.toolbarStore.getState(),
            profileIdForHistory: undefined,
          },
        });
      });
    },
  };
}

/**
 * Mounts `draftId`'s composer, makes the person's first edit and returns the
 * early agent that opens for it. The draft must already exist.
 */
export function openPrestartedStream(draftId: string): {
  readonly harness: MountedPrestartHarness;
  readonly session: FakePrestartSession;
  readonly toolbarStore: ComposerToolbarStore;
} {
  const toolbarStore = createPrestartToolbarStore();
  const harness = mountPrestartHarness({
    draftId,
    toolbarStore,
    hasSubmittableContent: true,
    closed: false,
  });
  harness.edit();
  const [session] = prestartHost.client.live;
  return { harness, session, toolbarStore };
}

/** The host acknowledges `session`, so a Send may take its ids. */
export function acknowledgePrestart(session: FakePrestartSession): void {
  act(() => {
    session.emitState("ready", null);
  });
}
