# Review

## Review contract

<!-- Format: pattern-audit/references/contract.md in the review-system skills. -->

A branch that changes a reference implementation, removes the last use of a deprecated pattern, or
adds a new pattern also updates this section.

### Risk tiers

A one-way door (a change that is difficult to reverse) is tier A at any path. A path that no row
matches is tier B.

| Tier | Paths | Reason |
| --- | --- | --- |
| A | `annotatekit/server.py` | Local HTTP server: token, Host and Origin checks, CSP, the files it sends, one reply |
| A | `protocol.md` | Public contract: hosts in any language serve the page by it |
| A | `annotatekit/__init__.py` | Public contract: the Python names that hosts import and pin |

### Reference implementations

| Concern | Path | Verified |
| --- | --- | --- |
| Page controls follow the send state | `annotatekit/web/view/page.js` | `01426c4` |
| Slow or failing delivery in browser checks | `tests/layout-probe/serve.py` | `01426c4` |

### Deprecated patterns

| Pattern | Detect | Paths | Use instead | Verified |
| --- | --- | --- | --- | --- |

### Verification commands

| Check | Command |
| --- | --- |
| Engine tests | `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover tests` |
