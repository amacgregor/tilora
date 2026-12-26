# Contributing to Tilora

Use Node 24 and run `npm ci`. Before submitting changes, run `npm test`,
`npm run lint`, `npm run typecheck` and `npm run build`. Add a regression
test for behavior changes. Use disposable browser profiles and local fixtures
for integration tests. Keep benchmark inputs and unrelated assets out of Git.
Refer to [SECURITY.md](SECURITY.md) for private reports.

For changes to electron-chrome-extensions, review the pinned router patch in
scripts/extension-router.cjs against the new upstream source. Verify that
the packaged worker and extension frames can call their own tab APIs and that
remote routing stays disabled. Follow the [release checks](docs/release.md).
