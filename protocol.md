# annotatekit protocol

What the page in `annotatekit/web/` needs from a host, in any language. The Python server
(`annotatekit/server.py`) is one implementation. A host that serves the page in another language
follows this file.

## Page root

The page root is `http://127.0.0.1:<port>/<token>/`.

- The server binds to `127.0.0.1` on a free port. The token is random, at least 128 bits, in
  URL-safe characters.
- Each request whose path does not start with `/<token>/` gets 403. The token in a query string
  does not count. The bare path `/<token>` gets 301 to `/<token>/`.
- The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, else 403. A `POST` with an
  `Origin` header must name the same address with `http://`, else 403.
- The path after the token is percent-decoded before the lookup.
- The empty path is `page.html`. The server sends the files of `web/` and the files of the host's
  folders, which win over a file of `web/` with the same path. It sends only `.html`, `.css`,
  `.js`, and `.woff2` files, with these content types:

  | Suffix | Content-Type |
  | --- | --- |
  | `.html` | `text/html; charset=utf-8` |
  | `.css` | `text/css; charset=utf-8` |
  | `.js` | `text/javascript; charset=utf-8` |
  | `.woff2` | `font/woff2` |

  Any other path gets 404.
- Each answer has these headers:

  ```text
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self';
    connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cache-Control: no-store
  Cross-Origin-Resource-Policy: same-origin
  ```

- `PUT`, `DELETE`, `PATCH`, and `OPTIONS` get 405 under the token.

## `GET doc`

The file that the page shows, as JSON:

```json
{ "file_name": "plan.md", "path": "/abs/path/plan.md", "title": null, "version": "0123456789ab",
  "markdown": "# Plan\n...", "target": "the agent that waits for this page" }
```

- `version`: the first 12 hex digits of the sha256 of the file bytes.
- `markdown`: the file as UTF-8; a byte that is not valid UTF-8 becomes U+FFFD. `file_name` and
  `path` show a name that is not valid UTF-8 with U+FFFD too.
- `title`: the host's title for the header, or `null` for the first `#` heading.
- `target`: who gets the reply, as the page names it.
- The host records `version` as the version that a page showed. A file that cannot be read gets 500.

## `POST submit`

The page sends its comments once, as `Content-Type: application/json` with a `Content-Length`:

```json
{ "sections": [ { "heading": "Approach", "comment": "Too vague.",
                  "anchor": { "kind": "item", "text": "Check the token", "line": 12 } } ],
  "general": "Thanks.", "version": "0123456789ab", "decision": "approve" }
```

- `sections`: at most 500 entries, in page order. `heading` is the text of the `##` heading.
  `comment` is the text. `anchor` is left out for a comment on the whole section.
- `anchor`: `kind` is one of `quote item row paragraph code heading blockquote`. `text` has 1 to
  201 characters. `line` is a whole number from 1 to 10,000,000, or `null` or left out.
- `general`: the general comment.
- `version`: the version from `GET doc`.
- Any other key is a field of the host's button, such as `decision`. The host reads it.

The host answers:

| Status | When | Body |
| --- | --- | --- |
| 200 | The reply was delivered. | `{ "ok": true, "target": "...", ...answer }`: the host's fields; a host's `target` wins |
| 400 | Not JSON, not UTF-8, nested too deep, a bad shape or anchor, a host refusal, or a reply that is not valid UTF-8 or has a NUL byte | `{ "ok": false, "error": "..." }` |
| 403 | A wrong token, `Host`, or `Origin` | text |
| 404 | A `POST` to another path | text |
| 409 | A reply was already sent, or no page has loaded `GET doc` yet | `{ "ok": false, "error": "..." }` |
| 411 | No `Content-Length` | text |
| 413 | A body over 1,000,000 bytes (text), or a reply over 100,000 bytes (JSON) | text or JSON |
| 415 | Another content type | text |
| 502 | The delivery failed | `{ "ok": false, "error": "..." }` |

A host may refuse a body with another status of its own, with the same JSON body. One reply per
page: the 409 checks run before the host reads the body. After a reply, the host stops serving. A
refused reply keeps the page open, so the user can send again.

## Optional: the file viewer

The file-viewer plugin asks for two more routes. A host that has no files answers
`GET files` with `{ "files": [] }`.

- `GET files`: `{ "files": ["path", ...] }`, the files that the host lets the page show.
- `GET file?path=<path>`: `{ "path": "<path>", "text": "..." }`, or 404 with the same body for
  each refusal: a path off the list, a path that resolves outside the root or to a file off the
  list, a file that is not a regular file, a file over 1,000,000 bytes, or a file with a NUL byte.
