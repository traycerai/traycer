import {
  QueryClient,
  QueryObserver,
  queryOptions,
} from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { invalidateBotConnectorSettings } from "../use-direct-connector-action";

describe("invalidateBotConnectorSettings", () => {
  it("cancels an in-flight bot read and fetches that prefix again", async () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, networkMode: "always" },
      },
    });
    const botKey = ["bot-connector-settings", "bot-1"] as const;
    const otherKey = ["environment", "mcp-servers"] as const;
    let botFetches = 0;
    let otherFetches = 0;
    await client.prefetchQuery(
      queryOptions({
        queryKey: otherKey,
        queryFn: () => {
          otherFetches += 1;
          return otherFetches;
        },
      }),
    );
    let started: () => void = () => {
      throw new Error("the bot read was not armed");
    };
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const observer = new QueryObserver(client, {
      queryKey: botKey,
      networkMode: "always",
      queryFn: ({ signal }) => {
        botFetches += 1;
        if (botFetches === 1) {
          started();
          return new Promise<number>((_resolve, reject) => {
            const abort = (): void => {
              reject(
                new DOMException("The bot read was cancelled.", "AbortError"),
              );
            };
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          });
        }
        return botFetches;
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await firstStarted;
    await invalidateBotConnectorSettings(client);
    expect(botFetches).toBe(2);
    expect(observer.getCurrentResult().data).toBe(2);
    expect(otherFetches).toBe(1);
    expect(client.getQueryData(otherKey)).toBe(1);
    unsubscribe();
    observer.destroy();
  });
});
