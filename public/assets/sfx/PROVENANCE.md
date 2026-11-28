# SFX starter pack — provenance

The sounds in this folder are the Resources shelf's bundled SFX starters
(Phase 4). Every one comes from a **Kenney** (kenney.nl) audio pack and is
licensed **Creative Commons Zero — CC0 1.0**
(<https://creativecommons.org/publicdomain/zero/1.0/>): free for personal
and commercial use, no attribution required. The license was verified two
ways on the retrieval date: each pack page on kenney.nl states "License:
Creative Commons CC0", and each downloaded pack zip contains a
`License.txt` stating the same ("License (Creative Commons Zero, CC0) …
You may use these assets in personal and commercial projects. Credit
(Kenney or www.kenney.nl) would be nice but is not mandatory."). We credit
Kenney here anyway, because the pack exists: sounds by
[Kenney](https://kenney.nl).

Retrieved: **2026-11-28**, from the pack pages below (the site's own
download flow — no mirrors).

## Per-file record

| Shipped file | Source pack | Original file | Source page |
| --- | --- | --- | --- |
| ui-click.mp3 | Interface Sounds | Audio/click_001.ogg | https://kenney.nl/assets/interface-sounds |
| back.mp3 | Interface Sounds | Audio/back_001.ogg | https://kenney.nl/assets/interface-sounds |
| pop.mp3 | Interface Sounds | Audio/pluck_001.ogg | https://kenney.nl/assets/interface-sounds |
| whoosh.mp3 | Interface Sounds | Audio/maximize_001.ogg | https://kenney.nl/assets/interface-sounds |
| riser.mp3 | Digital Audio | Audio/phaserUp1.ogg | https://kenney.nl/assets/digital-audio |
| sweep-down.mp3 | Interface Sounds | Audio/minimize_001.ogg | https://kenney.nl/assets/interface-sounds |
| success-chime.mp3 | Interface Sounds | Audio/confirmation_001.ogg | https://kenney.nl/assets/interface-sounds |
| error.mp3 | Interface Sounds | Audio/error_001.ogg | https://kenney.nl/assets/interface-sounds |
| notification-ding.mp3 | Interface Sounds | Audio/bong_001.ogg | https://kenney.nl/assets/interface-sounds |
| soft-impact.mp3 | Impact Sounds | Audio/impactSoft_medium_000.ogg | https://kenney.nl/assets/impact-sounds |
| pickup.mp3 | Digital Audio | Audio/highUp.ogg | https://kenney.nl/assets/digital-audio |
| toggle.mp3 | Interface Sounds | Audio/toggle_001.ogg | https://kenney.nl/assets/interface-sounds |
| drop.mp3 | Interface Sounds | Audio/drop_001.ogg | https://kenney.nl/assets/interface-sounds |

All files above: license **CC0 1.0**, author **Kenney (kenney.nl)**.

## Conditioning (CC0 permits modification)

Kenney ships OGG Vorbis, which Safari's `<audio>` cannot play, so each
pick was converted and lightly conditioned with ffmpeg — content is
otherwise unchanged:

1. Dead air trimmed at head and tail
   (`silenceremove` at −50 dB, run forward and reversed).
2. Peak-normalized to −3 dBFS so no starter clips or blasts next to the
   others (two-pass: `volumedetect`, then `volume`).
3. Encoded to MP3 at 128 kbps (`libmp3lame`).

`scripts/verify-sfx-starters.mjs` cross-checks this folder, the shelf
catalog (`STARTER_SFX` in `src/services/resourcesCatalog.js`), and this
file against each other, so the three can't drift apart unnoticed.
