"use strict";

const { spawnSync } = require("node:child_process");
const { readFileSync, renameSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { dirname, join } = require("node:path");

const fixture = JSON.parse(
  readFileSync(join(dirname(process.execPath), "t18-fixture.json"), "utf8"),
);
const processTime = spawnSync(
  fixture.powerShellPath,
  [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `(Get-Process -Id ${process.pid}).StartTime.ToUniversalTime().ToString('o')`,
  ],
  { encoding: "utf8", timeout: 10_000, windowsHide: true },
);
if (processTime.error) throw processTime.error;
if (processTime.status !== 0) {
  throw new Error("The disposable runtime creation time is unconfirmed");
}
const started = processTime.stdout.trim();
if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(started)) {
  throw new Error("The disposable runtime creation time is unconfirmed");
}

const processIdentity = {
  pid: process.pid,
  processStartIdentity: `win32:${started}`,
};
const record = join(fixture.root, `runtime.${process.pid}.json`);
const recordScratch = join(fixture.root, `runtime.${process.pid}.tmp`);
writeFileSync(recordScratch, JSON.stringify(processIdentity), { flag: "wx" });
renameSync(recordScratch, record);

const server = createServer((request, response) => {
  if (request.method === "POST" && request.url === "/proof-stop") {
    response.writeHead(202, { Connection: "close" }).end();
    server.close(() => process.exit(0));
    return;
  }
  if (request.url !== "/activity") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end('{"busy":false}');
});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  const metadata = {
    ...processIdentity,
    hostId: "t18-disposable-host",
    version: fixture.hostVersion,
    websocketUrl: `ws://127.0.0.1:${port}/rpc`,
    startedAt: started,
  };
  const body = JSON.stringify(metadata);
  const temporary = join(
    dirname(fixture.pidFile),
    `p${process.pid.toString(36)}`,
  );
  writeFileSync(temporary, body, { flag: "wx" });
  renameSync(temporary, fixture.pidFile);
});
