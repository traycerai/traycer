import { use } from "react";
import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  runnerHostQueryScopeId,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";
import { RunnerHostContext } from "@/providers/runner-host-context";

const TELEGRAM_SCHEME = "tg";

function telegramInstalledQueryOptions(runner: IRunnerHost | null) {
  return queryOptions<boolean>({
    queryKey: runnerQueryKeys.telegramInstalled(
      runner === null ? null : runnerHostQueryScopeId(runner),
    ),
    queryFn: async () => {
      if (runner === null) return false;
      const registered = await runner.getRegisteredUrlSchemes([
        TELEGRAM_SCHEME,
      ]);
      return registered.includes(TELEGRAM_SCHEME);
    },
    // The person may install it and come back.
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

/** Whether Telegram's own app is on this computer or phone. */
export function useTelegramInstalledQuery(): UseQueryResult<boolean> {
  return useQuery(telegramInstalledQueryOptions(use(RunnerHostContext)));
}
