import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import * as http from "node:http";

export interface NetworkRequest {
  readonly url: string;
  readonly body: Buffer;
}

export interface LocalIngest {
  /** What the transport's `httpModule` option takes. */
  readonly httpModule: {
    request(
      options: RequestOptions | string | URL,
      callback: ((res: IncomingMessage) => void) | undefined,
    ): ClientRequest;
  };
  /** The requests the server received, oldest first. */
  readonly received: NetworkRequest[];
  /** How many requests were made through `httpModule`. */
  requestCount(): number;
  reset(): void;
  close(): Promise<void>;
}

/**
 * A loopback server standing in for the reporting service. The module keeps
 * each request's method, path and headers, records the host it was asked for,
 * and sends it to the server over plain HTTP.
 */
export async function startLocalIngest(): Promise<LocalIngest> {
  const received: NetworkRequest[] = [];
  const requestedHosts: string[] = [];
  let requests = 0;
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        url: `https://${requestedHosts.shift() ?? ""}${request.url ?? ""}`,
        body: Buffer.concat(chunks),
      });
      response.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the local ingest has no TCP address");
  }
  const port = address.port;
  return {
    httpModule: {
      request(options, callback) {
        if (typeof options === "string" || options instanceof URL) {
          throw new Error("the transport passes request options");
        }
        requests += 1;
        requestedHosts.push(options.hostname ?? "");
        return http.request(
          {
            method: options.method,
            path: options.path,
            headers: options.headers,
            hostname: "127.0.0.1",
            port,
          },
          callback,
        );
      },
    },
    received,
    requestCount: () => requests,
    reset: () => {
      received.length = 0;
      requestedHosts.length = 0;
      requests = 0;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
