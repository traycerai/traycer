/**
 * The live toolbar over a real query cache: a re-read of `autoJudge.get` blanks
 * the judge's verdict and brings it back, and only the permissions item, which
 * shows it, may draw for that.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { AutoJudgeGetResponse } from "@traycer/protocol/host/auto-mode/contracts";
import { AUTO_JUDGE_UNAVAILABLE_DESCRIPTION } from "@/components/home/data/landing-options";
import { ComposerTileIdProvider } from "@/components/home/composer/composer-tile-context";
import { ComposerToolbar } from "@/components/home/toolbar/composer-toolbar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createAppQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

const harness = vi.hoisted(() => ({
  client: null as object | null,
  draws: { permissions: 0, model: 0, attach: 0, send: 0 },
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => harness.client,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: () => true,
  useHostMethodSchemaVersion: (_hostId: string | null, method: string) =>
    method === "providers.list" || method === "agent.gui.listHarnesses"
      ? { major: 9, minor: 1 }
      : null,
}));
// Each wrapper counts the draws the toolbar gives that item.
vi.mock(
  "@/components/home/pickers/permissions-picker",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/home/pickers/permissions-picker")
      >();
    return {
      ...actual,
      PermissionsPicker: (
        props: ComponentProps<typeof actual.PermissionsPicker>,
      ) => {
        harness.draws.permissions += 1;
        return <actual.PermissionsPicker {...props} />;
      },
    };
  },
);
vi.mock("@/components/home/toolbar/composer-model-picker", () => ({
  ComposerModelPicker: () => {
    harness.draws.model += 1;
    return null;
  },
}));
vi.mock(
  "@/components/home/toolbar/composer-attach-image-button",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/home/toolbar/composer-attach-image-button")
      >();
    return {
      ...actual,
      ComposerAttachImageButton: (
        props: ComponentProps<typeof actual.ComposerAttachImageButton>,
      ) => {
        harness.draws.attach += 1;
        return <actual.ComposerAttachImageButton {...props} />;
      },
    };
  },
);
vi.mock(
  "@/components/home/composer/composer-send-button",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/home/composer/composer-send-button")
      >();
    return {
      ...actual,
      ComposerSendButton: (
        props: ComponentProps<typeof actual.ComposerSendButton>,
      ) => {
        harness.draws.send += 1;
        return <actual.ComposerSendButton {...props} />;
      },
    };
  },
);

/** A host whose judge is blocked, and whose next verdict read can be held. */
function createFixture() {
  const queryClient = createAppQueryClient();
  let requestSeq = 0;
  let held: PromiseWithResolvers<void> | null = null;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestSeq += 1;
      return `req-${String(requestSeq)}`;
    },
    handlers: {
      "agent.gui.listHarnesses": () => ({ harnesses: [] }),
      "providers.list": () => ({ providers: [], native: null }),
      "agent.gui.listModels": (params) => ({
        harnessId: params.harnessId,
        models: [],
      }),
      "autoJudge.get": async () => {
        const response: AutoJudgeGetResponse = {
          selection: null,
          effective: { source: "fallback" },
          blocked: { reason: "provider-disabled" },
        };
        await held?.promise;
        return response;
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  harness.client = spine.createRequester(mockRemoteHostEntry);
  return {
    queryClient,
    hostId: mockRemoteHostEntry.hostId,
    holdReads: () => {
      held = Promise.withResolvers<void>();
    },
    releaseReads: () => {
      held?.resolve();
      held = null;
    },
  };
}

function toolbarStore() {
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "composer-toolbar-judge-read-test",
    values: {
      ultracode: false,
      permission: "full_access",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
}

function autoRow(): HTMLElement {
  return screen.getByRole("menuitemradio", { name: /^Auto\s*Experimental/ });
}

describe("ComposerToolbar while the judge verdict is re-read", () => {
  afterEach(() => {
    cleanup();
    harness.client = null;
  });

  it("draws the permissions item alone, its Auto row silent until the read lands", async () => {
    const fixture = createFixture();
    const nothing = () => undefined;
    render(
      <QueryClientProvider client={fixture.queryClient}>
        <TooltipProvider>
          <ComposerTileIdProvider tileId="tile-1">
            <ComposerToolbar
              presentation={false}
              store={toolbarStore()}
              onAttachImages={nothing}
              onAttachFiles={nothing}
              canSubmit
              attachmentPending={false}
              onSubmit={nothing}
              activeTurnStatus={null}
              stopDisabled={false}
              onStopTurn={null}
              composerDisabledHint={null}
              dictation={null}
              dictationPreparing={null}
              settingsLocked={false}
              settingsPending={false}
              createProfileHostId={null}
              runTargetHostId={fixture.hostId}
              terminalLoginSurface={null}
              chatLineCarriesAutoMode={null}
            />
          </ComposerTileIdProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.pointerDown(screen.getByRole("button", { name: "Full access" }), {
      button: 0,
    });
    await waitFor(() =>
      expect(autoRow().textContent).toContain(
        AUTO_JUDGE_UNAVAILABLE_DESCRIPTION,
      ),
    );
    const drawn = { ...harness.draws };

    fixture.holdReads();
    act(() => {
      void fixture.queryClient.invalidateQueries({
        queryKey: hostQueryKeys.methodScope(fixture.hostId, "autoJudge.get"),
      });
    });
    await waitFor(() =>
      expect(autoRow().textContent).not.toContain(
        AUTO_JUDGE_UNAVAILABLE_DESCRIPTION,
      ),
    );
    act(() => {
      fixture.releaseReads();
    });
    await waitFor(() =>
      expect(autoRow().textContent).toContain(
        AUTO_JUDGE_UNAVAILABLE_DESCRIPTION,
      ),
    );

    expect(harness.draws.permissions).toBeGreaterThan(drawn.permissions);
    expect(harness.draws).toEqual({
      ...drawn,
      permissions: harness.draws.permissions,
    });
  });
});
