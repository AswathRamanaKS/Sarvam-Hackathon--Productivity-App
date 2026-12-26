// Records the mic and hands over clips under Sarvam's 30 second limit.
// It cuts at a pause where it can, and overlaps clips slightly so no word is lost.

const SOFT = 18_000; // after this, cut at the next pause
const HARD = 27_000; // cut here even mid-sentence
const OVERLAP = 300;

export async function startRecording({ onClip, onLevel, onError }) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser can’t record. Type it instead.');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true } }); } catch (e) {
    throw new Error(e.name === 'NotAllowedError' ? 'The browser blocked the microphone. Allow it from the address bar, or type instead.' : 'No microphone was found. Type it instead.');
  }
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t));
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);

  let queue = Promise.resolve(); // clips are transcribed in order
  let active;
  let quietSince = 0;

  function begin() {
    const mr = new MediaRecorder(stream, { mimeType: type });
    const parts = [];
    const ended = new Promise((r) => { mr.onstop = r; });
    mr.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    mr.start();
    active = { started: performance.now(), async finish() {
      mr.stop(); await ended;
      const blob = new Blob(parts, { type: type.split(';')[0] });
      queue = queue.then(() => onClip(blob)).catch(onError);
    } };
  }
  begin();

  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    const rms = Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length);
    onLevel(rms * 6);
    const now = performance.now();
    if (rms > 0.012) quietSince = now;
    const age = now - active.started;
    if (age > HARD || (age > SOFT && now - quietSince > 350)) {
      const old = active;
      begin();
      setTimeout(() => old.finish(), OVERLAP);
    }
  }, 80);

  return {
    async stop() {
      clearInterval(timer);
      await new Promise((r) => setTimeout(r, OVERLAP + 20)); // let a clip that is being cut finish first
      await active.finish();
      stream.getTracks().forEach((t) => t.stop());
      ctx.close();
      await queue;
    },
  };
}
