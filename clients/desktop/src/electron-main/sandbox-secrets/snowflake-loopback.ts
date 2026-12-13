import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { SnowflakeLoopback } from "@traycer-clients/shared/host-client/snowflake-browser-session";

/** The page the person's browser shows once the sign-in has come back. */
const DONE_PAGE =
  "<!doctype html><meta charset=utf-8><title>Traycer</title>" +
  "<p>You can close this tab and return to Traycer.</p>";

/**
 * A one-shot listener on `127.0.0.1` for the Snowflake sign-in to come back
 * to: any free port, the query of the first request that carries
 * `expectedState`, then closed. Nothing it receives is logged. Anything else
 * (another method, another `state`, none) is refused and does not end the
 * wait, so another process on this computer cannot cut the sign-in short.
 */
export async function listenSnowflakeLoopback(
  expectedState: string,
): Promise<SnowflakeLoopback> {
  let settle: ((query: URLSearchParams | null) => void) | null = null;
  let received: URLSearchParams | null = null;
  const server = createServer(
    (request: IncomingMessage, response: ServerResponse) => {
      if (request.method !== "GET" || request.url === undefined) {
        response.writeHead(405).end();
        return;
      }
      const query = new URL(request.url, "http://127.0.0.1").searchParams;
      if (query.get("state") !== expectedState) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        })
        .end(DONE_PAGE);
      if (received !== null) return;
      received = query;
      settle?.(query);
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("The sign-in listener has no port.");
  }
  return {
    redirectUri: `http://127.0.0.1:${address.port}`,
    waitForCallback: (timeoutMs) =>
      new Promise<URLSearchParams | null>((resolve) => {
        if (received !== null) {
          resolve(received);
          return;
        }
        const timer = setTimeout(() => {
          settle = null;
          resolve(null);
        }, timeoutMs);
        settle = (query) => {
          clearTimeout(timer);
          settle = null;
          resolve(query);
        };
      }),
    close: () => {
      settle?.(null);
      server.close();
      server.closeAllConnections();
    },
  };
}
