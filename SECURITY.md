# Reporting security issues

Please report security issues privately to the maintainer at
[amacgregor@allanmacgregor.com](mailto:amacgregor@allanmacgregor.com).
Include the affected revision, OS, package format, a minimal reproduction with
disposable data, and the expected and observed behavior. Omit credentials,
vault contents, profiles, cookies, private URLs and session files. Please keep
details out of public issues until a fix is available.

Tilora is experimental. Security fixes target the current main branch. There
is no automatic update service. Rebuild or install a verified replacement to
pick up fixes to Tilora, Electron and Chromium. Keeper updates are manual.

Use a working Chromium sandbox. Report packages that disable it. Load only
trusted extensions and keep unpacked development extensions in a separate
profile from Keeper. An extension can read or change pages within its grants.
