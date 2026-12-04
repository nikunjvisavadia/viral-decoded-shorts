// Renders the Short with Remotion (React components -> MP4, no browser window).

import fs from 'node:fs';
import path from 'node:path';
import {ROOT} from './config.mjs';

export const FPS = 30;
const ENTRY = path.join(ROOT, 'video', 'index.jsx');
const COMPOSITION = 'Short';

/** Only what the video needs: keeps research notes out of the render bundle. */
function videoProps(episode, timeline, config, audioFile) {
  return {
    episode: {
      topic: episode.topic,
      category: episode.category,
      theme: episode.theme,
      scenes: episode.scenes,
    },
    timeline,
    audioFile,
    musicFile: episode.music?.file ?? null,
    musicVolume: config.music?.volume ?? 0.07,
    channel: {name: config.channel.name},
  };
}

async function prepare(dir, episode, timeline, config, log) {
  const {bundle} = await import('@remotion/bundler');
  const {selectComposition} = await import('@remotion/renderer');
  const assets = path.join(dir, 'assets');
  const hasAudio = fs.existsSync(path.join(assets, 'audio.wav'));
  fs.mkdirSync(assets, {recursive: true});

  log('  bundling the video project...');
  const serveUrl = await bundle({entryPoint: ENTRY, publicDir: assets});
  const inputProps = videoProps(episode, timeline, config, hasAudio ? 'audio.wav' : null);
  const composition = await selectComposition({serveUrl, id: COMPOSITION, inputProps});
  return {serveUrl, inputProps, composition};
}

/**
 * Memory limits. Background video makes every browser tab decode frames, which
 * crashed the renderer on a 16 GB laptop with other apps open; fewer tabs and a
 * capped frame cache keep it stable.
 */
function resourceOptions(episode, config) {
  const footage = episode.scenes.some((scene) => scene.bg);
  const wanted = config.render?.concurrency ?? 3;
  return {
    concurrency: footage ? Math.min(wanted, config.render?.footageConcurrency ?? 2) : wanted,
    offthreadVideoCacheSizeInBytes: (config.render?.videoCacheMB ?? 400) * 1024 * 1024,
    offthreadVideoThreads: 2,
  };
}

/** Writes <dir>/video.mp4 and <dir>/cover.png. */
export async function renderEpisode({episode, timeline, config, dir, log = () => {}}) {
  const {renderMedia, renderStill} = await import('@remotion/renderer');
  const {serveUrl, inputProps, composition} = await prepare(dir, episode, timeline, config, log);
  const limits = resourceOptions(episode, config);

  const videoPath = path.join(dir, 'video.mp4');
  let lastShown = -1;
  log(`  rendering ${composition.durationInFrames} frames (${(composition.durationInFrames / FPS).toFixed(1)}s)...`);
  await renderMedia({
    composition,
    serveUrl,
    codec: 'h264',
    outputLocation: videoPath,
    inputProps,
    ...limits,
    onProgress: ({progress}) => {
      const percent = Math.floor(progress * 10) * 10;
      if (percent > lastShown) {
        lastShown = percent;
        log(`  ${percent}%`);
      }
    },
  });

  // Cover = the hook scene once its text has finished animating in.
  const coverPath = path.join(dir, 'cover.png');
  const coverFrame = Math.min(composition.durationInFrames - 1, Math.round(1.6 * FPS));
  await renderStill({
    composition,
    serveUrl,
    output: coverPath,
    frame: coverFrame,
    inputProps,
    offthreadVideoCacheSizeInBytes: limits.offthreadVideoCacheSizeInBytes,
  });

  return {videoPath, coverPath, seconds: composition.durationInFrames / FPS};
}

/** Writes the channel artwork (profile picture and banner) into outDir. */
export async function renderBrand({config, outDir, log = () => {}}) {
  const {bundle} = await import('@remotion/bundler');
  const {renderStill, selectComposition} = await import('@remotion/renderer');
  fs.mkdirSync(outDir, {recursive: true});
  log('  bundling the video project...');
  const serveUrl = await bundle({entryPoint: ENTRY});
  const inputProps = {channel: {name: config.channel.name, tagline: config.channel.tagline}};
  // YouTube limits: profile picture 4 MB, banner 6 MB (so the big banner is a JPEG).
  const jobs = [
    {id: 'Avatar', file: 'profile-picture.png', options: {imageFormat: 'png'}},
    {id: 'Banner', file: 'banner.jpg', options: {imageFormat: 'jpeg', jpegQuality: 92}},
  ];
  const files = [];
  for (const job of jobs) {
    const composition = await selectComposition({serveUrl, id: job.id, inputProps});
    const output = path.join(outDir, job.file);
    await renderStill({composition, serveUrl, output, inputProps, ...job.options});
    files.push(output);
    log(`  ${job.file}`);
  }
  return files;
}

/** Writes one PNG per scene to <dir>/stills, for a quick look without watching the video. */
export async function renderStills({episode, timeline, config, dir, log = () => {}}) {
  const {renderStill} = await import('@remotion/renderer');
  const {serveUrl, inputProps, composition} = await prepare(dir, episode, timeline, config, log);
  const out = path.join(dir, 'stills');
  fs.mkdirSync(out, {recursive: true});
  const files = [];
  for (const scene of timeline.scenes) {
    // 70% through the scene: entrance animations are done, captions are showing.
    const at = scene.start + (scene.end - scene.start) * 0.7;
    const frame = Math.min(composition.durationInFrames - 1, Math.round(at * FPS));
    const file = path.join(out, `scene-${String(scene.index + 1).padStart(2, '0')}.png`);
    await renderStill({composition, serveUrl, output: file, frame, inputProps});
    files.push(file);
    log(`  ${path.basename(file)}`);
  }
  return files;
}
