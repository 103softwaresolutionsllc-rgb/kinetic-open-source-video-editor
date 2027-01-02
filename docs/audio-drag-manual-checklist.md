# Audio-drag manual checklist

Playwright covers drag, snap, cross-track moves, and playhead placement.
These remaining checks need a person, headphones, and a real pointer.

1. Drag a music clip under a spoken video and listen through the join. The music should stay locked to the picture; there should be no jump when the playhead crosses the clip start.
2. Snap a voiceover so its start meets the previous clip's end. Listen across that boundary for a gap, overlap, or doubled syllable.
3. Drag the same clip quickly back and forth, then drop it. The waveform should stay under the clip, and the inspector Start value should match what you hear.
4. Move a clip to a second audio track, mute the first track, and confirm only the moved clip is silent or audible as expected.
5. On a laptop trackpad, drag an audio clip without it jumping onto the video track or selecting the wrong clip.
6. After the drag, export a short MP4 and confirm the soundtrack still lines up with the picture.
