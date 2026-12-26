import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Socket } from "node:net";
import {
  mcpApprovalTarget,
  mcpLoginReturnSchema,
  type McpLoginReturn,
} from "@traycer/protocol/host/mcp-remote-login";

function readReturn(
  req: IncomingMessage,
  redirect: URL,
  state: string,
): McpLoginReturn | null {
  const target = req.url;
  if (
    req.method !== "GET" ||
    req.headersDistinct.host?.length !== 1 ||
    req.headers.host !== redirect.host ||
    !target ||
    target.includes("#") ||
    target.split("?", 1)[0] !== redirect.pathname
  )
    return null;
  const query = new URLSearchParams(target.slice(redirect.pathname.length));
  for (const key of redirect.searchParams.keys()) {
    const values = query.getAll(key);
    const fixed = redirect.searchParams.getAll(key);
    if (
      values.length !== fixed.length ||
      values.some((value, i) => value !== fixed[i])
    )
      return null;
  }
  if (query.get("state") !== state) return null;
  const fields: Record<string, string> = {};
  for (const key of ["code", "error", "iss", "state"]) {
    const values = query.getAll(key);
    if (values.length > 1) return null;
    if (values[0] !== undefined) fields[key] = values[0];
  }
  const parsed = mcpLoginReturnSchema.safeParse(fields);
  return parsed.success ? parsed.data : null;
}

// Bind in order so a busy second family always rolls back the first.
// A single synchronous claim covers both listeners, including keep-alives.
export async function listenForMcpReturn(
  authorizationUrl: string,
  signal: AbortSignal,
  receive: (result: McpLoginReturn) => void,
): Promise<"ready" | "busy" | "unsupported" | "failed"> {
  const target = mcpApprovalTarget(authorizationUrl);
  if (!target) return "unsupported";
  const { redirect, state } = target;
  const dual = redirect.hostname === "localhost";
  const hosts = dual
    ? ["127.0.0.1", "::1"]
    : [redirect.hostname === "[::1]" ? "::1" : "127.0.0.1"];
  const servers: Server[] = [];
  const sockets = new Set<Socket>();
  let ready = false;
  function close(keep: Socket | null): void {
    ready = false;
    signal.removeEventListener("abort", abort);
    for (const server of servers) server.close();
    for (const socket of sockets) if (socket !== keep) socket.destroy();
  }
  function abort(): void {
    close(null);
  }
  signal.addEventListener("abort", abort, { once: true });
  for (const host of hosts) {
    if (signal.aborted) {
      abort();
      return "failed";
    }
    const server = createServer(
      { maxHeaderSize: 16384, headersTimeout: 5000, requestTimeout: 5000 },
      (req, res) => {
        const result = ready ? readReturn(req, redirect, state) : null;
        if (result === null) {
          res.writeHead(404, { Connection: "close" }).end();
          return;
        }
        close(req.socket);
        res
          .writeHead(200, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            Connection: "close",
          })
          .end("Return to Traycer to check sign-in.");
        receive(result);
      },
    );
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.setTimeout(5000, () => socket.destroy());
    });
    const error = await new Promise<string | null>((resolve) => {
      server.once("error", (err: NodeJS.ErrnoException) =>
        resolve(err.code ?? "failed"),
      );
      server.listen(
        {
          host,
          port: Number(redirect.port),
          exclusive: true,
          ipv6Only: host === "::1",
        },
        () => resolve(null),
      );
    });
    if (error === null) {
      servers.push(server);
      continue;
    }
    if (dual && (error === "EAFNOSUPPORT" || error === "EADDRNOTAVAIL"))
      continue;
    abort();
    return error === "EADDRINUSE" ? "busy" : "failed";
  }
  if (!servers.length || signal.aborted) {
    abort();
    return "failed";
  }
  ready = true;
  return "ready";
}
