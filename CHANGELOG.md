# Changelog

The changes to annotatekit that a host sees: the Python API, the page API, and the protocol. The
version follows semver. A `0.x` minor release may break callers.

## 0.1.1 - 2026-12-07

### Fixed

- The comment fields, the general comment, and **Remove** are locked while a reply is sent, so no
  change is left out of the reply. A failed send unlocks them.

## 0.1.0 - 2026-12-05

First release. The engine comes out of the review page of the `AgkTF/skills` repository, with its
history.

### Added

- The Python package `annotatekit`: `Session(path, compose=..., assets=[...], deliver=...)`,
  `Server`, `ReplyError`, `parse_comments`, `deliver_hc`, `display_path`, `page_url`,
  `open_browser`, and `git_files`. No dependency outside the standard library.
- The page in `annotatekit/web/`, as ES modules with no global names: the renderer, the anchors,
  and the comment model in `core/`, the view in `view/page.js`, and the default `host.js` with one
  **Send** button.
- A host's `host.js`: plugins, the seven layout hooks, the buttons (`actions`), and `text`.
- Two plugins: `highlight` (syntax colors) and `file-viewer` (read-only files of a Git root).
- The markup contract for plugins: `data-chrome`, `data-group*`, and `data-tag`.
- `protocol.md`: the routes and statuses that a host serves, in any language.

### Fixed (from the review page)

- A page path with a percent-encoded character, such as `my%20styles.css`, is found.
- A `target` in the answer of `compose` is no longer replaced by the server's label.
- A file name that is not valid UTF-8 shows with U+FFFD in `GET doc` and in the reply, so the page
  can send a reply.
- A reply with a NUL byte gets 400 before the delivery, not a dropped request.
