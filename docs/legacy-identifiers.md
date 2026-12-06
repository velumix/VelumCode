# Legacy MuseCode identifiers

[Documentation](README.md) · [Data controls](data-controls.md)

Velum Code was previously MuseCode. A few machine-facing identifiers still use
the old name. They are **kept deliberately**; the product, installer, window
titles and documentation all say "Velum Code".

## Why keep them

These strings are storage and OS-integration keys, not branding:

- `com.velumix.musecode` locates the per-user configuration directory, the
  updater identity, the single-instance lock, the WebView data and the Windows
  notification registration.
- `com.velumix.musecode.phone` is the installed Android package identity.

Renaming any of them without a migration would point the app at empty
directories and leave existing history, credentials, bots, boards and
notification registrations orphaned. On Android it would install a second app
and break updates. A rename therefore needs, at minimum, a first-run migration
that copies the old data forward, a transition plan for the updater and
notification registration, and a new Android signing/package rollout. That cost
is not justified while the identifiers are invisible to users.

## Current mapping

| Identity | Value | Where | Status |
| --- | --- | --- | --- |
| Tauri bundle identifier | `com.velumix.musecode` | `src-tauri/tauri.conf.json` | Kept; drives the config directory below |
| Windows config directory | `%APPDATA%\com.velumix.musecode` | Derived from the bundle identifier | Kept |
| QA instance identifier | `com.velumix.musecode.qa.<hash>` | `src-tauri/src/lib.rs` | Kept; isolated QA identity derived from the config directory |
| Windows AppUserModelId | `com.velumix.musecode` | `src-tauri/src/windows_notifications.rs`, `src-tauri/nsis/installer-hooks.nsi` | Kept; notification registration must match the installer |
| Android application ID | `com.velumix.musecode.phone` | `android/app/build.gradle` | Kept; installed-app identity |
| Android signing alias / keystore | `musecode` / `musecode.p12` | `scripts/build-android.ps1`, `.github/workflows/release.yml` | Kept; signing identity |
| Configuration override (legacy) | `MUSE_CODE_CONFIG_DIR` | QA and smoke scripts | Still honored |
| Configuration override (preferred) | `VELUM_CODE_CONFIG_DIR` | `src-tauri/src/paths.rs` | New spelling; wins over the legacy variable |
| CLI path variable | `VELUM_CODE_CLI` | `src-tauri/src/pty.rs` | Renamed; internal to one spawned shell, nothing persists |

`docs/images/musecode-*.png` are just historical screenshot filenames; they are
not identities.

## Using the configuration override

`VELUM_CODE_CONFIG_DIR` (preferred) or `MUSE_CODE_CONFIG_DIR` (legacy) points
the app at an isolated configuration directory. This is for development and QA
runs only; it is not a provider setting and it does not change where project
files or the memory vault live unless those paths are set separately.

## Renaming later

If the identity is ever renamed, do it as one coordinated change:

1. On first launch, copy or move `%APPDATA%\com.velumix.musecode` to the new
   directory when the new one is absent, and keep reading the old one until the
   migration is confirmed.
2. Keep the old Windows AppUserModelId registration until the notification
   activator is re-registered under the new ID.
3. Publish the updater transition explicitly; the old identity must hand off to
   the new one.
4. Treat the Android package rename as a new install with its own signing and
   release notes, or keep the phone package unchanged.
