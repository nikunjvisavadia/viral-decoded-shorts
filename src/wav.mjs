// Minimal mono WAV helpers, so the pipeline needs no ffmpeg for audio work.

/** Float32 samples (-1..1) -> 16-bit PCM mono WAV file bytes. */
export function encodeWav(samples, sampleRate) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    data.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** WAV file bytes -> mono Float32 samples. Handles 8/16/24/32-bit PCM and 32-bit float, any channel count. */
export function decodeWav(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a WAV file');
  }
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      fmt = {
        format: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        sampleRate: buffer.readUInt32LE(body + 4),
        bits: buffer.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      data = buffer.subarray(body, Math.min(buffer.length, body + size));
    }
    offset = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV file is missing its fmt or data chunk');

  const bytes = fmt.bits / 8;
  const frames = Math.floor(data.length / (bytes * fmt.channels));
  const samples = new Float32Array(frames);
  const read = (pos) => {
    if (fmt.format === 3) return data.readFloatLE(pos);
    if (bytes === 1) return (data.readUInt8(pos) - 128) / 128;
    if (bytes === 2) return data.readInt16LE(pos) / 0x8000;
    if (bytes === 3) return data.readIntLE(pos, 3) / 0x800000;
    return data.readInt32LE(pos) / 0x80000000;
  };
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) sum += read((i * fmt.channels + c) * bytes);
    samples[i] = sum / fmt.channels;
  }
  return {samples, sampleRate: fmt.sampleRate};
}

export function silence(seconds, sampleRate) {
  return new Float32Array(Math.max(0, Math.round(seconds * sampleRate)));
}

export function concatSamples(parts) {
  const out = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Where the audible speech starts and ends, in seconds. */
export function speechBounds(samples, sampleRate, threshold = 0.015) {
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) < threshold) first++;
  if (first === samples.length) return {start: 0, end: samples.length / sampleRate};
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) < threshold) last--;
  return {start: first / sampleRate, end: (last + 1) / sampleRate};
}

/** Cuts leading/trailing silence, keeping a little padding so words are not clipped. */
export function trimSilence(samples, sampleRate, {padStart = 0.04, padEnd = 0.1, threshold = 0.015} = {}) {
  const bounds = speechBounds(samples, sampleRate, threshold);
  const from = Math.max(0, Math.floor((bounds.start - padStart) * sampleRate));
  const to = Math.min(samples.length, Math.ceil((bounds.end + padEnd) * sampleRate));
  return samples.slice(from, to);
}

/** Short fades at both ends so joined lines never click. */
export function fadeEdges(samples, sampleRate, seconds = 0.008) {
  const n = Math.min(Math.floor(seconds * sampleRate), Math.floor(samples.length / 2));
  for (let i = 0; i < n; i++) {
    const gain = i / n;
    samples[i] *= gain;
    samples[samples.length - 1 - i] *= gain;
  }
  return samples;
}
