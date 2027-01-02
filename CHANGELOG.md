# Changelog

All notable changes to this project are documented here. This project adheres to
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Per-release notes and signed binaries are published on the
[Releases](https://github.com/traycerai/traycer/releases) page.

## [Unreleased]

### Changed

- `traycer agent list` now hides archived agents by default in text and JSON. The calling agent stays visible even if archived. Add `--include-archived` to restore the previous listing. Combine it with `--all` to include other people's agents too.
