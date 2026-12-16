import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { hostQueryKeys } from "@/lib/query-keys";

function Toolbar() {
  useComposerToolbarStore(
    null,
    {
      kind: "authoritative",
      settings: {
        harnessId: "opencode",
        model: "saved-model",
        ultracode: false,
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      },
    },
    null,
    {
      hostId: null,
      hostClient: null,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      stagedSurfaceKey: null,
      sendsToRestingSandbox: false,
    },
  );
  return null;
}

it("shares one provider observer for account selection and model visibility while active", () => {
  const client = new QueryClient();
  const tree = (active: boolean) => (
    <QueryClientProvider client={client}>
      <SurfaceActivityProvider active={active}>
        <Toolbar />
      </SurfaceActivityProvider>
    </QueryClientProvider>
  );
  const view = render(tree(true));
  const observers = () =>
    client
      .getQueryCache()
      .findAll({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "providers.list",
          ),
      })
      .reduce((sum, query) => sum + query.getObserversCount(), 0);
  expect(observers()).toBe(1);
  view.rerender(tree(false));
  expect(observers()).toBe(0);
  view.rerender(tree(true));
  expect(observers()).toBe(1);
  view.unmount();
  expect(observers()).toBe(0);
  client.clear();
});
