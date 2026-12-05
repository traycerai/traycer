# Desktop release pipeline

Desktop releases — the signed `.dmg` / `.zip` / Windows / Linux installers and
the auto-update feeds — are **built and signed in Traycer's internal
repository** and published to this repo's [Releases](../../releases) cross-repo.
Signing secrets never enter this open-source repo, so the release workflows live
internally rather than here.

For local development and packaging from this repo:

- `make dev-desktop` — run the desktop dev shell against production with a
  downloaded host. See [`AGENTS.md`](AGENTS.md).
- `bun run package` — produce an **unsigned** packaged Electron binary.
- `bun run package:dir` — unpacked package for a faster smoke test.

## Arch Linux package

The Linux x64 build produces `release/traycer-desktop-linux-x86_64.pkg.tar.zst`.
The build runner needs `bsdtar` and `zstd`. Build in a root build container
or a user namespace that maps the build user to root so FPM records root
ownership in the package's mtree. On an Arch build machine FPM's bundled
Ruby also needs `libxcrypt-compat`. To build just the Arch installer locally
from `clients/desktop/`, stage the bundled Linux x64 CLI and set
`VITE_DESKTOP_LOCAL_STORAGE_KEY` to a disposable test value. Both commands below
pass the installed Electron version to electron-builder.

```bash
electron_version="$(node -p "require('electron/package.json').version")"
```

The regular-user build runs in a user namespace.

```bash
VITE_APP_VERSION=1.2.3 unshare -Ur -- bun run package --linux pacman --x64 \
  -c.extraMetadata.version=1.2.3 -c.electronVersion="$electron_version"
```

In a root build container, use a root-owned checkout and stage the CLI as
root so the package records root ownership for those files.

```bash
VITE_APP_VERSION=1.2.3 bun run package --linux pacman --x64 \
  -c.extraMetadata.version=1.2.3 -c.electronVersion="$electron_version"
```

In the internal Linux x64 release job, include `pacman` when passing an explicit
target list and add `traycer-desktop-linux-x86_64.pkg.tar.zst` to the existing
artifact collection and stable release upload. The Arch asset is downloaded
from GitHub Releases and installed with pacman. Its target skips generating
an Electron update feed entry.
