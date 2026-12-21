# Working on the starter

- Keep scene rules, input, assets, and saves outside src/.
- Keep Three pinned until both renderer paths are tested on the new version.
- Run npm test and npm run build for engine changes. Report smoke tests, physical GPU runs, and fallback tests separately.
- Preserve third-party notices. Examples must run without private site files or credentials.

When developing rendering features, check npm view three version, pin the latest stable release, adapt dependent apps and verify both backends before publishing. Do not float versions at runtime.
