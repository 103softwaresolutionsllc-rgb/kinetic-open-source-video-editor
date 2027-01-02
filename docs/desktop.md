# Kinetic desktop (Tauri v2)

The desktop package wraps the same Vite app. Editing and export still happen locally. Builds in this repo are **unsigned**. Do not add signing certificates or secrets here.

## Prerequisites

- Node.js 20+
- Rust stable (`rustup`)
- Platform libraries:
  - **Linux:** `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`
  - **Windows:** Microsoft C++ Build Tools and WebView2
  - **macOS:** Xcode Command Line Tools

## Develop

```bash
npm install
npm run tauri:dev
```

## Unsigned builds

```bash
npm install
npm run tauri:build
```

Outputs land under `src-tauri/target/release/bundle/`:

| Platform | Typical artifacts |
|---|---|
| Windows | `nsis/*.exe`, `msi/*.msi` |
| macOS | `macos/*.app`, `dmg/*.dmg` |
| Linux | `deb/*.deb`, `appimage/*.AppImage` |

CI builds unsigned artifacts for Windows, macOS, and Linux. Download them from the workflow run. Gatekeeper, SmartScreen, and similar OS checks will warn until someone signs the packages separately.

## Notes

- The desktop window loads the built `dist/` files. FFmpeg.wasm still loads its core from the same CDN the web app uses, so the first export needs network access unless that core is cached.
- Cross-origin isolation headers are set in both Vite and `src-tauri/tauri.conf.json`.
- The desktop CSP `connect-src` allows `'self'` and `blob:` so font, LUT, overlay, sound, waveform, and brand-logo fetches keep working inside the packaged app.
