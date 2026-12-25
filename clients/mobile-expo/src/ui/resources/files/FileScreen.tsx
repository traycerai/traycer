import {
  documentAssetKindOf,
  isImageAssetPath,
  isSvgAssetPath,
} from "@/lib/assets/image-extension-allowlist";
import {
  getBasename,
  getDirname,
  resolveAbsolutePath,
} from "@/lib/path/cross-platform-path";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from "react";
import { StyleSheet, View } from "react-native";
import { common } from "../../appearance";
import {
  MarkdownHostProvider,
  MarkdownScreen,
  useLinkHost,
} from "../../chat/Markdown";
import { request } from "../../create/creation";
import { AppText, EmptyState, SkeletonRows } from "../../parts";
import { BarContext, useBar, type MenuItem } from "../../shell/bar";
import { useNavigator, useStage } from "../../shell/navigator";
import { labStress } from "../lab-stress";
import type { Live } from "../read";
import { AssetError, loadAsset, loadSampleAsset, type Asset } from "./assets";
import { DocumentView, ImageView } from "./AssetView";
import { caretAt, type Place } from "./caret";
import { hasDraft } from "./drafts";
import { FileEditor } from "./FileEditor";
import {
  CodeView,
  displayText,
  LineTapContext,
  useHighlight,
} from "./CodeView";
import { FindBar, useFind } from "./FindBar";
import { Recent, useLoad } from "./load";
import {
  LARGEST_CODE,
  setCodeSize,
  SMALLEST_CODE,
  useCodeSize,
  useFileWrap,
} from "./preferences";
import { sampleText } from "./sample";
import { copyText, quickLook, shareFile, shareText } from "./share";

const READ_LIMIT = 500_000;
const MARKDOWN_LIMIT = 500_000;
/** The system's text field slows down past this. */
const EDIT_LIMIT = 200_000;

interface FileText {
  content: string | null;
  truncated: boolean;
  error: string | null;
}
const recentFiles = new Recent<FileText>(12);

async function readText(source: Live, workspacePath: string, filePath: string) {
  return request(source, "workspace.readFile", {
    workspacePath,
    filePath,
    maxBytes: READ_LIMIT,
  });
}

/** One file of a folder on the person's computer. */
export function FileScreen({
  remote,
  workspacePath,
  filePath,
  line,
}: {
  remote: Live | null;
  workspacePath: string;
  filePath: string;
  /** From 1. Opens the file there. */
  line: number | null;
}) {
  const image = isImageAssetPath(filePath);
  const document = documentAssetKindOf(filePath) !== null;
  const [source, setSource] = useState(false);
  if ((remote || labStress) && (document || (image && !source)))
    return (
      <AssetScreen
        remote={remote}
        workspacePath={workspacePath}
        filePath={filePath}
        showSource={isSvgAssetPath(filePath) ? () => setSource(true) : null}
      />
    );
  return (
    <TextScreen
      remote={remote}
      workspacePath={workspacePath}
      filePath={filePath}
      line={line}
      editAt={null}
      showImage={image ? () => setSource(false) : null}
      onEdited={null}
    />
  );
}

/** A file's editor, with the caret in one place. Done goes back. */
export function EditScreen({
  remote,
  workspacePath,
  filePath,
  place,
}: {
  remote: Live;
  workspacePath: string;
  filePath: string;
  place: Place;
}) {
  const navigator = useNavigator();
  return (
    <TextScreen
      remote={remote}
      workspacePath={workspacePath}
      filePath={filePath}
      line={place.line}
      editAt={place}
      showImage={null}
      onEdited={navigator.back}
    />
  );
}

export function pathItems(workspacePath: string, filePath: string): MenuItem[] {
  const absolute = resolveAbsolutePath(workspacePath, filePath);
  return [
    {
      title: "Copy Path",
      subtitle: absolute,
      symbol: "doc.on.doc",
      onPress: () => void copyText(absolute, "Copied path"),
    },
    {
      title: "Copy Relative Path",
      symbol: "doc.on.doc",
      onPress: () => void copyText(filePath, "Copied relative path"),
    },
  ];
}

export function useSizeItem(): MenuItem {
  const size = useCodeSize();
  return {
    title: "Text Size",
    symbol: "textformat.size",
    children: [
      {
        title: "Larger",
        symbol: "plus",
        disabled: size === LARGEST_CODE,
        onPress: () => setCodeSize(size + 1),
      },
      {
        title: "Smaller",
        symbol: "minus",
        disabled: size === SMALLEST_CODE,
        onPress: () => setCodeSize(size - 1),
      },
    ],
  };
}

function AssetScreen({
  remote,
  workspacePath,
  filePath,
  showSource,
}: {
  remote: Live | null;
  workspacePath: string;
  filePath: string;
  showSource: (() => void) | null;
}) {
  const { result, reload } = useLoad<Asset | AssetError>({
    remote,
    subject: JSON.stringify([remote?.hostId, workspacePath, filePath]),
    revision: 0,
    recent: null,
    load: async (source) => {
      try {
        if (!source) return await loadSampleAsset(filePath, "new");
        return await loadAsset(source, {
          kind: "file",
          workspacePath,
          filePath,
        });
      } catch (error) {
        if (error instanceof AssetError) return error;
        throw error;
      }
    },
  });
  const asset =
    result.status === "ready" && !(result.data instanceof AssetError)
      ? result.data
      : null;
  const share: MenuItem[] = asset
    ? [
        {
          title: "Quick Look",
          symbol: "eye",
          onPress: () => void quickLook(asset.uri, getBasename(filePath)),
        },
        {
          title: "Share or Save…",
          symbol: "square.and.arrow.up",
          onPress: () => void shareFile(asset.uri),
        },
      ]
    : [];
  useBar({
    title: getBasename(filePath),
    right: [
      {
        label: "File options",
        symbol: "ellipsis",
        menu: [
          ...share,
          ...(showSource
            ? [
                {
                  title: "Show Source",
                  symbol: "chevron.left.forwardslash.chevron.right" as const,
                  onPress: showSource,
                },
              ]
            : []),
          ...pathItems(workspacePath, filePath),
        ],
      },
    ],
  });
  if (result.status === "loading") return <SkeletonRows count={3} />;
  if (result.status === "error")
    return <Failed detail={result.message} retry={reload} />;
  if (result.data instanceof AssetError)
    return result.data.missing ? (
      <Missing />
    ) : (
      <EmptyState
        symbol="doc"
        title="No preview"
        detail={result.data.message}
        action={{ label: "Retry", onPress: reload }}
      />
    );
  const kind = documentAssetKindOf(filePath);
  return kind === null ? (
    <ImageView asset={result.data} name={getBasename(filePath)} />
  ) : (
    <DocumentView asset={result.data} kind={kind} />
  );
}

function Failed({ detail, retry }: { detail: string; retry: () => void }) {
  return (
    <EmptyState
      symbol="exclamationmark.triangle"
      title="Couldn’t load this file"
      detail={detail}
      action={{ label: "Retry", onPress: retry }}
    />
  );
}
function Missing() {
  return (
    <EmptyState
      symbol="questionmark.folder"
      title="File not found"
      detail="It may have been moved, renamed or deleted."
    />
  );
}

function TextScreen({
  remote,
  workspacePath,
  filePath,
  line,
  editAt,
  showImage,
  onEdited,
}: {
  remote: Live | null;
  workspacePath: string;
  filePath: string;
  line: number | null;
  /** Opens the editor there, once the file is read. */
  editAt: Place | null;
  showImage: (() => void) | null;
  /** Called when the person is done. Null shows the file again. */
  onEdited: (() => void) | null;
}) {
  const subject = JSON.stringify([
    remote?.userId,
    remote?.hostId,
    workspacePath,
    filePath,
  ]);
  const { result, reload } = useLoad<FileText>({
    remote,
    subject,
    revision: 0,
    recent: recentFiles,
    load: async (source) =>
      source ? readText(source, workspacePath, filePath) : sampleText(filePath),
  });
  const read = result.status === "ready" ? result.data : null;
  /** What the editor saved over `over`, until the file is read again. */
  const [saved, setSaved] = useState<{
    over: FileText | null;
    file: FileText;
  } | null>(null);
  const mine = saved !== null && saved.over === read ? saved.file : null;
  const file = mine ?? read;
  // Editing an old copy would end in a conflict with the file as it is.
  const current = mine !== null || (result.status === "ready" && !result.stale);
  const identity = useMemo(
    () =>
      remote === null || remote.unaryVersion("workspace.writeFile") === null
        ? null
        : {
            userId: remote.userId,
            hostId: remote.hostId,
            workspacePath,
            filePath,
          },
    [remote, workspacePath, filePath],
  );
  const text =
    file === null || file.error !== null || file.truncated
      ? null
      : file.content;
  const editable =
    identity !== null && text !== null && text.length <= EDIT_LIMIT;
  /** Asked for. `place` is where the caret starts, or null for the first tap. */
  const [wanted, setWanted] = useState<{ place: Place | null } | null>(
    editAt && { place: editAt },
  );
  // Held while the editor is open, so a later read can't take it away.
  const [editing, setEditing] = useState<{
    disk: string;
    caret: number | null;
  } | null>(null);
  if (wanted !== null && editing === null && editable && current)
    setEditing({
      disk: text,
      caret: wanted.place && caretAt(text, wanted.place),
    });
  // An unsaved draft is never left behind unseen: the file opens on it.
  useEffect(() => {
    if (!editable || identity === null) return;
    let open = true;
    void hasDraft(identity).then((kept) => {
      if (open && kept) setWanted((held) => held ?? { place: null });
    });
    return () => {
      open = false;
    };
  }, [editable, identity]);
  const edit = useCallback((place: Place | null) => setWanted({ place }), []);

  if (editing !== null && remote !== null && identity !== null)
    return (
      <FileEditor
        remote={remote}
        identity={identity}
        disk={editing.disk}
        caret={editing.caret}
        readDisk={async () => {
          const latest = await readText(remote, workspacePath, filePath);
          if (latest.error !== null) throw new Error(latest.error);
          if (latest.truncated || latest.content === null)
            throw new Error(
              "The latest file is too large to load completely. Your draft was kept.",
            );
          return latest.content;
        }}
        onDone={(content) => {
          const next = { content, truncated: false, error: null };
          recentFiles.set(subject, next);
          if (onEdited !== null) return onEdited();
          setSaved({ over: read, file: next });
          setWanted(null);
          setEditing(null);
          reload();
        }}
      />
    );
  return (
    <Reading
      remote={remote}
      workspacePath={workspacePath}
      filePath={filePath}
      line={line}
      showImage={showImage}
      file={file}
      failure={result.status === "error" ? result.message : null}
      reload={reload}
      edit={editable ? edit : null}
    />
  );
}

function Reading({
  remote,
  workspacePath,
  filePath,
  line,
  showImage,
  file,
  failure,
  reload,
  edit,
}: {
  remote: Live | null;
  workspacePath: string;
  filePath: string;
  line: number | null;
  showImage: (() => void) | null;
  /** Null until the file is read. */
  file: FileText | null;
  failure: string | null;
  reload: () => void;
  /** Stays the same function. Null where the file can't be edited. */
  edit: ((place: Place | null) => void) | null;
}) {
  const [wrap, setWrap] = useFileWrap();
  const [preview, setPreview] = useState(false);
  const sizeItem = useSizeItem();
  const content = file?.content ?? null;
  const lines = useMemo(
    () =>
      content === null
        ? []
        : content.replaceAll("\r\n", "\n").split("\n").map(displayText),
    [content],
  );
  const highlighted = useHighlight(content, filePath);
  const find = useFind(lines);
  const [opened, setOpened] = useState<{ row: number; column: number } | null>(
    null,
  );
  const target = lines.length > 0 && line !== null ? line - 1 : null;
  useEffect(() => {
    if (target !== null)
      setOpened({ row: Math.min(target, lines.length - 1), column: 0 });
  }, [target]);
  const current = find.current;
  const focus = useMemo(
    () => (current ? { row: current.line, column: current.start } : opened),
    [current, opened],
  );

  const onLine = useMemo(
    () => edit && ((at: number, column: number) => edit({ line: at, column })),
    [edit],
  );

  const markdown = /\.(md|markdown)$/i.test(filePath);
  const canPreview =
    markdown && content !== null && content.length <= MARKDOWN_LIMIT;
  const previewing = canPreview && preview;
  const name = getBasename(filePath);
  useBar({
    title: name,
    right: [
      ...(markdown
        ? [
            {
              label: previewing ? "Show Markdown" : "Show Preview",
              symbol: previewing
                ? ("chevron.left.forwardslash.chevron.right" as const)
                : ("doc.richtext" as const),
              disabled: !canPreview,
              onPress: () => {
                find.stop();
                setPreview(!preview);
              },
            },
          ]
        : []),
      {
        label: "File options",
        symbol: "ellipsis" as const,
        menu: [
          ...(edit === null
            ? []
            : [
                {
                  title: "Edit",
                  symbol: "pencil" as const,
                  onPress: () => edit(null),
                },
              ]),
          {
            title: "Find in File",
            symbol: "magnifyingglass",
            disabled: previewing || content === null,
            onPress: find.start,
          },
          {
            title: "Word Wrap",
            symbol: "text.alignleft",
            selected: wrap,
            disabled: previewing,
            onPress: () => setWrap(!wrap),
          },
          sizeItem,
          ...(showImage
            ? [
                {
                  title: "Show Image",
                  symbol: "photo" as const,
                  onPress: showImage,
                },
              ]
            : []),
          {
            title: "",
            inline: true,
            children: [
              ...pathItems(workspacePath, filePath),
              {
                title: "Copy Contents",
                symbol: "doc.on.clipboard",
                disabled: content === null,
                onPress: () => {
                  if (content !== null)
                    void copyText(
                      content,
                      file?.truncated ? "Copied the loaded part" : "Copied",
                    );
                },
              },
              {
                title: "Share or Save…",
                symbol: "square.and.arrow.up",
                disabled: content === null || file?.truncated,
                onPress: () => {
                  if (content !== null) void shareText(name, content);
                },
              },
            ],
          },
        ],
      },
    ],
  });

  if (failure !== null) return <Failed detail={failure} retry={reload} />;
  if (file === null) return <SkeletonRows count={12} />;
  if (content === null)
    return (
      <Failed
        detail={file.error ?? "This file has no text to show."}
        retry={reload}
      />
    );
  const banner = file.truncated ? (
    <AppText kind="footnote" tone="notice" style={styles.banner}>
      Preview truncated. This file is too large to load completely.
    </AppText>
  ) : null;
  if (previewing)
    return (
      <Preview
        remote={remote}
        workspacePath={workspacePath}
        filePath={filePath}
        text={content}
        banner={banner}
      />
    );
  return (
    <View style={common.fill}>
      {banner}
      <LineTapContext value={onLine}>
        <CodeView
          lines={lines}
          highlighted={highlighted}
          wrap={wrap}
          matches={find.byLine}
          current={current}
          focus={focus}
          header={null}
          onRefresh={reload}
        />
      </LineTapContext>
      <FindBar find={find} label="Find in file" note={null} />
    </View>
  );
}

const noNames: ReadonlyMap<string, string> = new Map();
const ownBar = () => undefined;

/** A Markdown file as a page. Its links to other files open them here. */
function Preview({
  remote,
  workspacePath,
  filePath,
  text,
  banner,
}: {
  remote: Live | null;
  workspacePath: string;
  filePath: string;
  text: string;
  banner: ReactElement | null;
}) {
  const { task } = useStage();
  const host = useLinkHost({
    taskId: task?.id ?? "",
    hostId: remote?.hostId ?? "",
    roots: () => [
      getDirname(resolveAbsolutePath(workspacePath, filePath)),
      workspacePath,
    ],
    folder: null,
    names: noNames,
    openChat: null,
  });
  return (
    <View style={common.fill}>
      {banner}
      <MarkdownHostProvider value={host}>
        <BarContext value={ownBar}>
          <MarkdownScreen text={text} />
        </BarContext>
      </MarkdownHostProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { paddingHorizontal: 16, paddingVertical: 8 },
});
