import assert from 'node:assert/strict';
import {test} from 'node:test';
import {concatSamples, decodeWav, encodeWav, silence, speechBounds, trimSilence} from '../src/wav.mjs';

function tone(seconds, rate, amplitude = 0.5) {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / rate);
  return out;
}

test('encode then decode returns the same audio', () => {
  const samples = tone(0.1, 24000);
  const decoded = decodeWav(encodeWav(samples, 24000));
  assert.equal(decoded.sampleRate, 24000);
  assert.equal(decoded.samples.length, samples.length);
  for (let i = 0; i < samples.length; i += 97) assert.ok(Math.abs(decoded.samples[i] - samples[i]) < 1e-3);
});

test('WAV header reports the right sizes', () => {
  const wav = encodeWav(new Float32Array(1000), 22050);
  assert.equal(wav.length, 44 + 2000);
  assert.equal(wav.readUInt32LE(40), 2000);
  assert.equal(wav.readUInt32LE(24), 22050);
});

test('out-of-range samples are clipped, not wrapped', () => {
  const decoded = decodeWav(encodeWav(Float32Array.from([2, -2]), 8000));
  assert.ok(decoded.samples[0] > 0.99);
  assert.ok(decoded.samples[1] < -0.99);
});

test('speechBounds finds where the sound is', () => {
  const rate = 16000;
  const samples = concatSamples([silence(0.5, rate), tone(1, rate), silence(0.25, rate)]);
  const bounds = speechBounds(samples, rate);
  assert.ok(Math.abs(bounds.start - 0.5) < 0.01);
  assert.ok(Math.abs(bounds.end - 1.5) < 0.01);
});

test('trimSilence removes padding but keeps the speech', () => {
  const rate = 16000;
  const samples = concatSamples([silence(0.5, rate), tone(1, rate), silence(0.5, rate)]);
  const trimmed = trimSilence(samples, rate, {padStart: 0.04, padEnd: 0.1});
  assert.ok(Math.abs(trimmed.length / rate - 1.14) < 0.02);
});

test('decodeWav rejects files that are not WAV', () => {
  assert.throws(() => decodeWav(Buffer.from('this is not audio at all, sorry')), /Not a WAV/);
});
