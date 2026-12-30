import { LinkNeedsClickError } from "@traycer-clients/shared/platform/link-needs-click-error";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { use, useCallback } from "react";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { showBlockedLinkToast } from "@/lib/links/blocked-link-toast";
import { runnerMutationKeys } from "@/lib/query-keys/runner-mutation-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { platformOriginFromSignInUrl } from "@/lib/auth/platform-base-url";

const UNAVAILABLE = "The desktop link opener is unavailable.";

// An authorization URL can carry state. Give each call its own one-use
// handoff before TanStack yields, leaving the cached variables empty.
function handoff(url: string) {
  let held: string | null = url;
  return () => {
    const value = held;
    held = null;
    if (value === null) throw new Error(UNAVAILABLE);
    return value;
  };
}

/**
 * The desktop bridge - the only door out of the app (A2, A5, A6).
 *
 * A RunnerHost request, so it is a TanStack Query mutation like every other
 * one (gui-app AGENTS.md, "Backend calls -> TanStack Query"): the key lives in
 * `runnerMutationKeys`, the failure toast is `onError`, and `isPending` is
 * what a link surface disables on while an OS handoff is outstanding - the job
 * the hand-rolled `useLinkOpenInFlight` guard used to do.
 *
 * A link the browser blocks (`LinkNeedsClickError`) still rejects, and its
 * toast offers the same address on a button instead of reporting a failure.
 */
export function useOpenExternalLink() {
  const runnerHost = use(RunnerHostContext);
  const { set, read } = useSubmittedSecretInput<() => string>(UNAVAILABLE);
  const mutation = usePressCapturedMutation<void, Error, void, () => string>(
    read,
    {
      mutationKey: runnerMutationKeys.openExternalLink(),
      retry: false,
      mutationFn: async (_input, take) => {
        const url = take();
        if (runnerHost === null) {
          throw new Error(UNAVAILABLE);
        }
        await runnerHost.openExternalLink(url);
      },
      onError: (error) => {
        if (error instanceof LinkNeedsClickError) return;
        toastFromRunnerError(error, "Couldn't open link");
      },
    },
  );
  const { mutateAsync: send } = mutation;
  const mutateAsync = useCallback(
    (url: string) => {
      const attempt = (address: string): Promise<void> => {
        set(handoff(address));
        return send().catch((error: unknown) => {
          if (error instanceof LinkNeedsClickError) {
            showBlockedLinkToast(address, reopen);
          }
          throw error;
        });
      };
      const reopen = (address: string): void => {
        void attempt(address).catch(() => undefined);
      };
      return attempt(url);
    },
    [send, set],
  );
  const mutate = useCallback(
    (url: string) => {
      void mutateAsync(url).catch(() => undefined);
    },
    [mutateAsync],
  );
  return { ...mutation, mutate, mutateAsync };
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
    const origin = runner && platformOriginFromSignInUrl(runner.signInUrl);
    if (!origin) throw new Error("Couldn't open your browser. Try again.");
    const launch = new URL("/connect/launch", origin);
    if (
      launch.protocol !== "https:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(launch.hostname)
    )
      throw new Error("Couldn't open your browser. Try again.");
    launch.hash = nonce;
    return launch.href;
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
          if (value === null)
            throw new Error("Couldn't open your browser. Try again.");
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
            } catch (error) {
              if (error instanceof LinkNeedsClickError) throw error;
              throw new Error("Couldn't open your browser. Try again.");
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
