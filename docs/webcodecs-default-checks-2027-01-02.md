# WebCodecs export — default-readiness checks

**Date:** 2027-01-02 · **Environment:** Playwright Chromium 161, Firefox 162, WebKit 27.2 on Linux x86_64.

These checks were required before WebCodecs could become the default exporter. This report records the automated run. The default-on change is a separate follow-up.

## What changed for the checks

- AAC is required in the MP4. If the browser cannot AAC-encode, the mix is written as WAV and remuxed to AAC with FFmpeg.wasm. Opus-in-MP4 is no longer written.
- Linux Apple WebKit is treated as unable to run WebCodecs video encode: `VideoEncoder.configure()` crashes that port. The app falls back to FFmpeg.wasm with an explicit console reason.

## (a) Desktop browsers

| Browser | WebCodecs video encode | Path used | Result |
|---|---|---|---|
| Chromium 161 | yes — H.264 `avc1.640028` | WebCodecs | 2.000 s MP4, H.264 + AAC, 136,355 bytes |
| Firefox 162 | yes — H.264 `avc1.640028` | WebCodecs | 2.000 s MP4, H.264 + AAC, 66,877 bytes |
| WebKit 27.2 | no — Linux WebKit `VideoEncoder.configure()` crashes | FFmpeg.wasm fallback | 2.023 s MP4, H.264 + AAC, 129,689 bytes; console: `WebCodecs export not used` |

AAC encode (`mp4a.40.2`) was **not** supported in Chromium or Firefox on this Linux host. Opus was supported. Native AAC encode was not used.

## (b) AAC audio

Every successful output carried an AAC audio stream:

- Chromium short export: AAC, 2.000 s, start 0.000 s
- Firefox short export: AAC, 2.000 s, start 0.000 s
- WebKit fallback: AAC, 2.023 s
- 600 s soak: AAC, 600.000 s

## (c) Long soak

Chromium exported a 600 s, 640×360, 24 fps H.264+AAC source through WebCodecs + FFmpeg AAC remux.

| Metric | Value |
|---|---|
| Expected duration | 600 s |
| Output duration | 600.004792 s |
| Video duration | 600.004792 s |
| Audio duration | 600.000 s |
| A/V duration delta | 0.004792 s |
| Audio codec | AAC |
| Video codec | H.264 (`avc1.640028`) |
| Output size | 30,253,943 bytes |
| Encode time | 49,516 ms |
| JS heap before / peak | 342,000,000 / 342,000,000 bytes (326.2 MB) |

A 120 s soak on the same path finished in 9,383 ms with duration 120.000955 s, A/V delta 0.000955 s, and heap 82.4 MB.

`performance.memory` stayed flat across the soak samples in headless Chromium, so the heap figures are a coarse ceiling rather than a frame-by-frame trace. Duration and A/V sync are the stronger soak signals.

## Verdict

All three checks passed on this host. WebCodecs can become the default exporter, with FFmpeg.wasm remaining the fallback.
