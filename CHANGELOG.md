# Changelog

## 0.1.3

- Looking up misquoted text is about 10 times faster on large documents, and no
  longer holds up the event loop for long.
- With a model, edits that match the document exactly are placed right away
  instead of waiting until all misquoted ones have been located.
- The npm package now includes this changelog.
- CI uses actions/checkout and actions/setup-node v7.

## 0.1.2

- Releases are now published from GitHub Actions with npm provenance.
- Added this changelog.

## 0.1.1

- `redthread/package.json` can now be required (it was blocked by the `exports` map).

## 0.1.0

- First release: `redline()`, `reviewDocument()`, `applyRedlines()`, `applyRedlinesSync()`,
  `acceptRedlines()`, `rejectRedlines()`, `listRedlines()`, `toInsDel()` and `findText()`.
