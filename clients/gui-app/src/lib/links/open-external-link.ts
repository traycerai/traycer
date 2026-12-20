import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { use } from "react";
import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { runnerMutationKeys } from "@/lib/query-keys/runner-mutation-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";

/**
 * The desktop bridge - the only door out of the app (A2, A5, A6).
 *
 * A RunnerHost request, so it is a TanStack Query mutation like every other
 * one (gui-app AGENTS.md, "Backend calls -> TanStack Query"): the key lives in
 * `runnerMutationKeys`, the failure toast is `onError`, and `isPending` is
 * what a link surface disables on while an OS handoff is outstanding - the job
 * the hand-rolled `useLinkOpenInFlight` guard used to do.
 */
export function useOpenExternalLink(): UseMutationResult<void, Error, string> {
  const runnerHost = use(RunnerHostContext);
  return useMutation<void, Error, string>({
    mutationKey: runnerMutationKeys.openExternalLink(),
    mutationFn: async (url: string): Promise<void> => {
      if (runnerHost === null) {
        throw new Error("The desktop link opener is unavailable.");
      }
      await runnerHost.openExternalLink(url);
    },
    onError: (error) => {
      toastFromRunnerError(error, "Couldn't open link");
    },
  });
}

/** A launcher is a capability. Neither its URL nor bridge errors enter Query state. */
export function useConnectorLauncher() {
  const runner = use(RunnerHostContext);
  const client = useQueryClient();
  return createConnectorLauncher(runner, client);
}

function createConnectorLauncher(
  runner: IRunnerHost | null,
  client: QueryClient,
) {
  function launchUrl(nonce: string): string {
    if (!runner) throw new Error("Couldn't open link");
    const base = new URL(runner.authnBaseUrl);
    if (
      base.protocol !== "https:" &&
      !(
        base.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)
      )
    )
      throw new Error("Couldn't open link");
    base.pathname =
      base.pathname.replace(/\/$/, "") + "/api/connector-returns/launch";
    base.search = "";
    base.hash = nonce;
    return base.href;
  }
  return {
    copyLaunch: async (nonce: Promise<string | null>) => {
      const clipboard = navigator.clipboard;
      if (
        typeof ClipboardItem === "function" &&
        typeof clipboard.write === "function"
      ) {
        // WebKit needs the write itself inside the press. Only the one-use
        // launcher produced after that press can supply the bytes.
        const text = nonce.then((value) => {
          if (value === null) throw new Error("Couldn't open link");
          return new Blob([launchUrl(value)], { type: "text/plain" });
        });
        // Construction or write can fail before the browser observes the item.
        void text.catch(() => undefined);
        await clipboard.write([new ClipboardItem({ "text/plain": text })]);
        return;
      }
      const value = await nonce;
      if (value !== null) await clipboard.writeText(launchUrl(value));
    },
    openLaunch: async (
      nonce: string,
      current: () => boolean,
    ): Promise<boolean> => {
      let once: string | null = launchUrl(nonce);
      let dispatched = false;
      const mutation = client
        .getMutationCache()
        .build<void, Error, void, unknown>(client, {
          mutationKey: runnerMutationKeys.connectorLaunch(),
          gcTime: 0,
          networkMode: "always",
          retry: 0,
          mutationFn: async () => {
            const url = once;
            once = null;
            if (!url || !runner || !current()) return;
            try {
              dispatched = true;
              await runner.openExternalLink(url);
            } catch {
              throw new Error("Couldn't open link");
            }
          },
        });
      try {
        await mutation.execute(undefined);
        return dispatched;
      } finally {
        client.getMutationCache().remove(mutation);
      }
    },
  };
}
