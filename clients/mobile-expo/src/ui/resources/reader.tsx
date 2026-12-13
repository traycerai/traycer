import {
  decodeMarkdownRevision,
  MARKDOWN_REVISION_HEAD_PATH,
} from "@traycer/protocol/persistence/epic/markdown-revision";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import { useState, type ReactNode } from "react";
import { FlatList, Image, ScrollView } from "react-native";
import { Action, common } from "../appearance";
import { Code, Detail, Empty, Note, Prose, Read, Row } from "./controls";
import { read, type Live, type Source } from "./read";
import type { Artifact } from "./records";

type ObjectRef = Omit<ArtifactObjectRef, "status">;
type ObjectSource = { remote: Live; epicId: string };
type Manifest = Record<string, ObjectRef>;

export function sampleBody(item: Artifact) {
  return (
    "# " +
    item.title +
    "\n\n" +
    (item.parentId
      ? "## Payment\n\n- Open the keyboard.\n- Check that the total still fits.\n- Keep the payment button above the keyboard."
      : "## Checkout\n\n- Start a guest order.\n- Use a saved address.\n- Apply a discount.\n\n## Result\n\nThe apartment number wraps onto a second line. The payment button still needs to move above the keyboard.")
  );
}

function Document({ text }: { text: string }) {
  return (
    <ScrollView>
      <Prose text={text} />
    </ScrollView>
  );
}

export function ArtifactBody({
  remote,
  task,
  item,
}: Source & { item: Artifact }) {
  if (!remote) return <Document text={sampleBody(item)} />;
  const source = { remote, epicId: task.id };
  if (item.kind === "file")
    return <ObjectReader {...source} object={item.object} name={item.title} />;
  if (item.kind === "html" || item.kind === "canvas")
    return <Files {...source} files={item.head.files} />;
  if ("head" in item && item.head)
    return (
      <ObjectReader
        {...source}
        object={item.head.files[MARKDOWN_REVISION_HEAD_PATH]}
        name={item.title}
        revision
      />
    );
  return (
    <>
      <Note>
        The live document is unavailable here. Choose a saved version to read.
      </Note>
      <Versions
        task={task}
        remote={remote}
        artifactId={item.id}
        kind={item.kind}
      />
    </>
  );
}

function Files({ remote, epicId, files }: ObjectSource & { files: Manifest }) {
  const [selected, select] = useState("");
  if (selected && Object.hasOwn(files, selected))
    return (
      <Detail title={selected} back={() => select("")}>
        <ObjectReader
          remote={remote}
          epicId={epicId}
          object={files[selected]}
          name={selected}
        />
      </Detail>
    );
  return (
    <FlatList
      data={Object.keys(files).sort()}
      keyExtractor={(path) => path}
      ListEmptyComponent={<Empty text="No files available." />}
      renderItem={({ item }) => (
        <Row
          label={item}
          description={files[item].mediaType}
          icon="file"
          onPress={() => select(item)}
        />
      )}
    />
  );
}

function ObjectReader({
  remote,
  epicId,
  object,
  name,
  revision,
}: ObjectSource & { object: ObjectRef; name: string; revision?: boolean }) {
  const { sha256, mediaType, byteLength } = object;
  const image = /^image\/(png|jpeg|webp|gif)$/.test(mediaType);
  if (!byteLength) return <Empty text="Empty file." />;
  if (byteLength > 4 * 1024 * 1024)
    return <Empty text="This file is too large to preview here." />;
  if (
    !image &&
    !revision &&
    !mediaType.startsWith("text/") &&
    !/json|xml|javascript|yaml/.test(mediaType)
  )
    return <Empty text="This file can’t be previewed on this phone." />;
  return (
    <Read
      remote={remote}
      key={sha256}
      load={async (source) => {
        if (!source) throw new Error();
        const request = {
          epicId,
          sha256,
          want: image
            ? { kind: "range" as const, offset: 0, length: byteLength }
            : { kind: "text" as const },
        };
        let result = await read(source, "epic.readArtifactObject", request);
        for (
          let attempt = 0;
          result.kind === "downloading" && attempt < 4;
          attempt++
        ) {
          result = await read(source, "epic.readArtifactObject", request);
        }
        if (result.kind === "text" && revision)
          return {
            kind: "markdown" as const,
            text: decodeMarkdownRevision(new TextEncoder().encode(result.text))
              .markdown,
          };
        return result;
      }}
    >
      {(result, retry) => {
        if (result.kind === "markdown") return <Document text={result.text} />;
        if (
          result.kind === "bytes" &&
          image &&
          result.mediaType === mediaType &&
          result.totalBytes === byteLength
        )
          return (
            <Image
              style={common.fill}
              resizeMode="contain"
              accessibilityLabel={name}
              source={{
                uri: "data:" + mediaType + ";base64," + result.bytesBase64,
              }}
            />
          );
        if (result.kind === "text")
          return /\.md$/i.test(name) || mediaType === "text/markdown" ? (
            <Document text={result.text} />
          ) : (
            <Code content={result.text} diff={false} truncated={false} />
          );
        return (
          <Empty
            text={
              result.kind === "downloading"
                ? "Still downloading this file."
                : "File unavailable."
            }
            retry={retry}
          />
        );
      }}
    </Read>
  );
}

interface Entry {
  id: string;
  title: string;
  date: number;
  body: ReactNode;
}
interface Page {
  entries: Entry[];
  next: string | null;
}
function History({
  remote,
  load,
  empty,
}: {
  remote: Live | null;
  load: (source: Live | null, cursor: string | null) => Promise<Page>;
  empty: string;
}) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, select] = useState<Entry | null>(null);
  const cursor = cursors.at(-1) ?? null;
  return (
    <Read remote={remote} key={cursor} load={(source) => load(source, cursor)}>
      {({ entries, next }) =>
        selected ? (
          <Detail title={selected.title} back={() => select(null)}>
            {selected.body}
          </Detail>
        ) : (
          <>
            {cursor && (
              <Action
                label="Newer"
                onPress={() => setCursors(cursors.slice(0, -1))}
              />
            )}
            <FlatList
              data={entries}
              keyExtractor={(item) => item.id}
              ListEmptyComponent={<Empty text={empty} />}
              renderItem={({ item }) => (
                <Row
                  icon="clock"
                  label={item.title}
                  description={new Date(item.date).toLocaleString()}
                  onPress={() => select(item)}
                />
              )}
            />
            {next && (
              <Action
                label="Older"
                onPress={() => setCursors([...cursors, next])}
              />
            )}
          </>
        )
      }
    </Read>
  );
}

export function Versions({
  task,
  remote,
  artifactId,
  kind,
}: Source & { artifactId: string; kind: Artifact["kind"] }) {
  const epicId = task.id;
  return (
    <History
      remote={remote}
      empty="No saved versions."
      load={async (source, cursor) => {
        if (!source || !remote)
          return {
            next: null,
            entries: [
              {
                id: "first",
                title: "Version 1",
                date: Date.now(),
                body: (
                  <Document
                    text={"# " + task.title + "\n\nCheck the mobile checkout."}
                  />
                ),
              },
            ],
          };
        const params = {
          epicId,
          artifactId,
          limit: 30,
          before: cursor ?? undefined,
        };
        if (kind === "html") {
          const page = await read(
            source,
            "epic.listHtmlArtifactVersions",
            params,
          );
          return {
            next: page.nextCursor,
            entries: page.versions.map((v) => ({
              id: v.id,
              title: "Version " + v.versionNumber,
              date: v.manifest.capturedAt,
              body: (
                <Files
                  remote={remote}
                  epicId={epicId}
                  files={v.manifest.files}
                />
              ),
            })),
          };
        }
        if (kind === "file") {
          const page = await read(
            source,
            "epic.listFileArtifactVersions",
            params,
          );
          return {
            next: page.nextCursor,
            entries: page.versions.map((v) => ({
              id: v.id,
              title: "Version " + v.versionNumber,
              date: v.capturedAt,
              body: (
                <ObjectReader
                  remote={remote}
                  epicId={epicId}
                  object={v.object}
                  name={task.title}
                />
              ),
            })),
          };
        }
        const page = await read(source, "epic.artifactVersions.list", {
          epicId,
          artifactId,
          cursor,
          limit: 30,
        });
        return {
          next: page.nextCursor,
          entries: page.entries.map((v) => ({
            id: v.observationId,
            title:
              v.provenance.kind === "agent"
                ? v.provenance.chatTitle || "Agent"
                : v.provenance.kind.replaceAll("_", " "),
            date: v.capturedAt,
            body: v.available ? (
              <Read
                remote={remote}
                load={async (live) => {
                  if (!live) throw new Error();
                  return read(live, "epic.artifactVersions.getBlob", {
                    epicId,
                    artifactId,
                    observationId: v.observationId,
                  });
                }}
              >
                {(blob) =>
                  blob.contentHash === v.contentHash ? (
                    <Document text={blob.markdown} />
                  ) : (
                    <Empty text="Version unavailable." />
                  )
                }
              </Read>
            ) : (
              <Empty text="Version unavailable." />
            ),
          })),
        };
      }}
    />
  );
}

export function Deleted({ remote, task }: Source) {
  const epicId = task.id;
  return (
    <History
      remote={remote}
      empty="No deleted artifacts."
      load={async (source, cursor) => {
        if (!source || !remote) return { next: null, entries: [] };
        const page = await read(source, "epic.deletedArtifacts.list", {
          epicId,
          cursor,
          limit: 50,
        });
        return {
          next: page.nextCursor,
          entries: page.entries.map((row) => {
            const deleteId = "deleteId" in row ? row.deleteId : null;
            const artifactId = row.artifactId;
            return {
              id: deleteId ?? artifactId,
              date: row.deletedAt,
              title: row.title || "Untitled artifact",
              body:
                "versionCount" in row && row.versionCount > 0 ? (
                  <Versions
                    remote={remote}
                    task={task}
                    kind={row.kind ?? "spec"}
                    artifactId={artifactId}
                  />
                ) : (
                  <Read
                    remote={remote}
                    load={async (live) => {
                      if (!live) throw new Error();
                      return read(live, "epic.deletedArtifacts.read", {
                        epicId,
                        artifactId,
                        deleteId,
                      });
                    }}
                  >
                    {(result) => {
                      switch (result.kind) {
                        case "markdown":
                          return <Document text={result.markdown} />;
                        case "html":
                          return (
                            <Files
                              remote={remote}
                              epicId={epicId}
                              files={result.version.manifest.files}
                            />
                          );
                        case "file":
                          return (
                            <ObjectReader
                              remote={remote}
                              epicId={epicId}
                              object={result.object}
                              name={result.name}
                            />
                          );
                        case "unavailable":
                          return (
                            <Empty text="This deleted artifact is unavailable." />
                          );
                      }
                    }}
                  </Read>
                ),
            };
          }),
        };
      }}
    />
  );
}
