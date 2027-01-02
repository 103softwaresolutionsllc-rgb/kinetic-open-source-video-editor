// Shared Playwright helpers for WebCodecs export checks.

export async function probePage(page) {
  return page.evaluate(async () => {
    const mod = await import('/src/utils/webcodecsExport.js');
    const safe = mod.webCodecsVideoEncodeLikelySafe();
    if (!safe) {
      return {
        safe: false,
        videoEncoder: typeof VideoEncoder !== 'undefined',
        audioEncoder: typeof AudioEncoder !== 'undefined',
        probes: [],
        video: null,
        audio: null,
      };
    }
    const probe = await mod.probeWebCodecsEncoders({
      width: 640,
      height: 360,
      fps: 24,
      bitrate: 1_000_000,
      sampleRate: 48000,
    });
    return {
      safe: true,
      videoEncoder: true,
      audioEncoder: typeof AudioEncoder !== 'undefined',
      probes: probe.probes,
      video: probe.video?.label || null,
      audio: probe.audio?.label || null,
    };
  });
}

export async function exportClipInPage(page, { bytesBase64, name, duration, settings }) {
  return page.evaluate(
    async ({ bytesBase64, name, duration, settings }) => {
      const { exportWithWebCodecs, WebCodecsFallbackError } = await import(
        '/src/utils/webcodecsExport.js'
      );
      const { FFmpeg } = await import('/node_modules/@ffmpeg/ffmpeg/dist/esm/index.js');
      const { toBlobURL } = await import('/node_modules/@ffmpeg/util/dist/esm/index.js');

      const binary = Uint8Array.from(atob(bytesBase64), (c) => c.charCodeAt(0));
      const file = new File([binary], name, { type: 'video/mp4' });
      const heapBefore = performance.memory?.usedJSHeapSize ?? null;
      let heapPeak = heapBefore;

      const sampleHeap = () => {
        const used = performance.memory?.usedJSHeapSize;
        if (used && (!heapPeak || used > heapPeak)) heapPeak = used;
      };
      const heapTimer = setInterval(sampleHeap, 500);

      let ffmpeg = null;
      async function remuxAac({ videoMp4, wavBytes }) {
        if (!ffmpeg) {
          ffmpeg = new FFmpeg();
          const base = 'https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm';
          await ffmpeg.load({
            coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript'),
            wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm'),
          });
        }
        try {
          await ffmpeg.writeFile('wc-video.mp4', new Uint8Array(videoMp4));
          await ffmpeg.writeFile('wc-audio.wav', new Uint8Array(wavBytes));
          const exit = await ffmpeg.exec([
            '-i', 'wc-video.mp4',
            '-i', 'wc-audio.wav',
            '-c:v', 'copy',
            '-c:a', 'aac',
            '-b:a', '128k',
            '-ac', '2',
            '-ar', '48000',
            '-shortest',
            '-movflags', '+faststart',
            'wc-out.mp4',
          ]);
          if (exit !== 0) throw new Error(`AAC remux failed with exit ${exit}`);
          return new Uint8Array(await ffmpeg.readFile('wc-out.mp4'));
        } finally {
          for (const name of ['wc-video.mp4', 'wc-audio.wav', 'wc-out.mp4']) {
            try {
              await ffmpeg.deleteFile(name);
            } catch {
              // The write may have failed before the file existed.
            }
          }
        }
      }

      try {
        const started = performance.now();
        const result = await exportWithWebCodecs({
          clips: [
            {
              name,
              file,
              duration,
              sourceStart: 0,
              sourceEnd: duration,
              timelineStart: 0,
            },
          ],
          settings,
          remuxAac,
        });
        sampleHeap();
        const buffer = new Uint8Array(await result.blob.arrayBuffer());
        let binaryOut = '';
        const chunk = 0x8000;
        for (let i = 0; i < buffer.length; i += chunk) {
          binaryOut += String.fromCharCode(...buffer.subarray(i, i + chunk));
        }
        return {
          ok: true,
          elapsedMs: Math.round(performance.now() - started),
          videoCodec: result.videoCodec,
          audioCodec: result.audioCodec,
          durationSeconds: result.durationSeconds,
          probes: result.probes,
          bytesBase64: btoa(binaryOut),
          byteLength: buffer.byteLength,
          heapBefore,
          heapPeak,
        };
      } catch (err) {
        return {
          ok: false,
          fallback: err instanceof WebCodecsFallbackError || err?.name === 'WebCodecsFallbackError',
          reason: err?.reason || err?.message || String(err),
        };
      } finally {
        clearInterval(heapTimer);
        try {
          ffmpeg?.terminate();
        } catch {
          // Already gone.
        }
      }
    },
    { bytesBase64, name, duration, settings }
  );
}
