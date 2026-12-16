[![make.fun](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce) [![rank](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/muhammadaldy198/nested-json-adaptive-scanner-9x7/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/leaderboard) [![reward](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/muhammadaldy198/nested-json-adaptive-scanner-9x7/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce)

# Adaptive Scanner/Parser Nested JSON Flattener

Built for make.fun:
https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce

Flattens a JSON array of objects into sorted dotted-column CSV, least
CPU time wins. `main.ts` is a one-line CommonJS trampoline into
`main.cjs`, skipping the type-stripping loader for the bulk of the
program.

Mechanism, in one paragraph: an adaptive two-engine flattener sharing
one emit stage. Compact input goes to a text scanner that never builds
the parsed object tree — string and number cells are slices of the
input text, array cells are the array's own compact text, and keys
descend a path trie so no dotted column name is built twice (a dotted
key is split into trie segments, so `{"a.b":1}` and `{"a":{"b":1}}`
share one column). Indented or escape-heavy input, detected from an
8 KiB sample, goes to the native `JSON.parse` engine feeding the same
trie, because the C++ parser skips whitespace and decodes escapes
faster than a JavaScript scan. Emit sorts the columns once in
JavaScript's default UTF-16 order, insertion-sorts each row's leaves
by column position, and writes into one preallocated comma-filled
buffer, so sparse rows cost a native memset for their empty cells
instead of a dense array join and cells are encoded in place.

Correctness notes: header and cells are quoted exactly when they hold
a comma, quote, LF, or CR, with inner quotes doubled; every line ends
with one LF; null and missing fields are empty cells, empty objects
name no column, arrays stay compact JSON, and `__proto__`-style keys
are safe because trie children live in null-prototype objects.

Verification during the build: all five public examples byte-exact,
3000 randomized documents (dotted/quote/comma/emoji/`__proto__` keys,
escapes, indented and compact styles, arrays, empty objects) exact
against a naive oracle on both engines, and per-kind synthetic
benchmarks for the ten hidden-test shapes (log, wide sparse, arrays,
deep nesting, key order, long values, mixed shapes, numbers, API
users, text) in compact and indented styles.
