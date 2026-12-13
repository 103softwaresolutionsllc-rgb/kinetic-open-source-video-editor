// Boundary transitions for exports (crossfade / dip to black / wipe).
//
// A transition lives on the INCOMING clip as clip.transitionIn =
// { type: 'crossfade' | 'dip' | 'wipe', duration: seconds } and
// describes the join between that clip and the one before it.
//
// Rendering model (all against the already-encoded, uniform segment
// files — same resolution, fps and stream layout):
//   - crossfade / wipe: the last d seconds of A and the first d of B
//     are rendered into one transition segment of length d (xfade /
//     acrossfade). The export runs d shorter per such boundary.
//   - dip: the last d/2 of A fades to black and the first d/2 of B
//     fades in from black; the two halves form one transition segment
//     of length d. Total length is unchanged.
// Each clip's body is re-trimmed by the amounts its boundaries took,
// and the ordinary concat join then runs over
// [body0, T1, body1, T2, body2, …]. A transition render that fails
// fails the export with the step named — never a silent hard cut.

export const TRANSITION_TYPES = [
  { id: 'none', label: 'None (hard cut)' },
  { id: 'crossfade', label: 'Crossfade' },
  { id: 'dip', label: 'Dip to black' },
  { id: 'wipe', label: 'Wipe' },
];

const XFADE_NAMES = { crossfade: 'fade', wipe: 'wipeleft' };
const MIN_BODY_SECONDS = 0.1;

// Pure planning: given the ordered clips with their encoded segment
// durations, decide each boundary's takes. Returns the boundaries
// plus per-clip head/tail trims (seconds of encoded segment).
export function planBoundaryTransitions(items) {
  const headTrim = items.map(() => 0);
  const tailTrim = items.map(() => 0);
  const boundaries = [];

  for (let i = 1; i < items.length; i++) {
    const t = items[i].transitionIn;
    if (!t || !t.type || t.type === 'none') continue;
    let d = Math.min(Number(t.duration) || 0, 2);
    if (d <= 0) continue;

    const a = i - 1;
    const b = i;
    let aTake = t.type === 'dip' ? d / 2 : d;
    let bTake = t.type === 'dip' ? d / 2 : d;

    // Never let a boundary eat a clip's whole body.
    aTake = Math.min(
      aTake,
      Math.max(0, items[a].duration - headTrim[a] - MIN_BODY_SECONDS)
    );
    bTake = Math.min(
      bTake,
      Math.max(0, items[b].duration - tailTrim[b] - MIN_BODY_SECONDS)
    );
    if (aTake <= 0 || bTake <= 0) continue;

    if (t.type === 'dip') {
      d = aTake + bTake;
    } else {
      // xfade needs both sides the same length.
      d = Math.min(aTake, bTake);
      aTake = d;
      bTake = d;
    }

    tailTrim[a] = aTake;
    headTrim[b] = bTake;
    boundaries.push({ incomingIndex: b, type: t.type, duration: d, aTake, bTake });
  }

  return { boundaries, headTrim, tailTrim };
}

// Render bodies + transition segments into the ffmpeg filesystem.
// execStep(label, args) must throw on failure (exportVideo's
// execWithTimeout does). Returns { joinFiles, tempFiles }.
export async function renderBoundaryTransitions({
  execStep,
  plan,
  items,
  segFiles,
  setMessage,
}) {
  const { boundaries, headTrim, tailTrim } = plan;
  const tempFiles = [];
  const byIncoming = new Map(boundaries.map((b) => [b.incomingIndex, b]));
  const encodeArgs = [
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-c:a', 'aac',
    '-ar', '44100',
    '-ac', '2',
  ];

  const bodies = [];
  for (let i = 0; i < items.length; i++) {
    const head = headTrim[i];
    const tail = tailTrim[i];
    if (head <= 0 && tail <= 0) {
      bodies.push(segFiles[i]);
      continue;
    }
    const name = `tbody${i}.mp4`;
    const len = Math.max(0.05, items[i].duration - head - tail);
    await execStep(`Trimming clip ${i + 1} for its transition`, [
      '-ss', `${head}`,
      '-i', segFiles[i],
      '-t', `${len}`,
      ...encodeArgs,
      name,
    ]);
    tempFiles.push(name);
    bodies.push(name);
  }

  const joinFiles = [];
  for (let i = 0; i < items.length; i++) {
    const boundary = byIncoming.get(i);
    if (boundary) {
      const a = i - 1;
      const name = `trans${i}.mp4`;
      setMessage?.(
        `Rendering transition ${boundaries.indexOf(boundary) + 1} of ${boundaries.length}…`
      );
      if (boundary.type === 'dip') {
        await execStep(`Rendering dip transition before clip ${i + 1}`, [
          '-ss', `${items[a].duration - boundary.aTake}`,
          '-t', `${boundary.aTake}`,
          '-i', segFiles[a],
          '-ss', '0',
          '-t', `${boundary.bTake}`,
          '-i', segFiles[i],
          '-filter_complex',
          `[0:v]fade=t=out:st=0:d=${boundary.aTake}[va];` +
            `[1:v]fade=t=in:st=0:d=${boundary.bTake}[vb];` +
            `[0:a]afade=t=out:st=0:d=${boundary.aTake}[aa];` +
            `[1:a]afade=t=in:st=0:d=${boundary.bTake}[ab];` +
            `[va][aa][vb][ab]concat=n=2:v=1:a=1[v][a]`,
          '-map', '[v]',
          '-map', '[a]',
          ...encodeArgs,
          name,
        ]);
      } else {
        await execStep(`Rendering transition before clip ${i + 1}`, [
          '-ss', `${items[a].duration - boundary.aTake}`,
          '-t', `${boundary.aTake}`,
          '-i', segFiles[a],
          '-ss', '0',
          '-t', `${boundary.bTake}`,
          '-i', segFiles[i],
          '-filter_complex',
          `[0:v][1:v]xfade=transition=${XFADE_NAMES[boundary.type]}:duration=${boundary.duration}:offset=0[v];` +
            `[0:a][1:a]acrossfade=d=${boundary.duration}[a]`,
          '-map', '[v]',
          '-map', '[a]',
          ...encodeArgs,
          name,
        ]);
      }
      tempFiles.push(name);
      joinFiles.push(name);
    }
    joinFiles.push(bodies[i]);
  }

  return { joinFiles, tempFiles };
}
