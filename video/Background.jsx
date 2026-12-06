import React from 'react';
import {AbsoluteFill, Img, Loop, OffthreadVideo, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';

/**
 * Stock footage behind one scene: a video clip, or a photo with a slow
 * "Ken Burns" zoom and drift so it never looks frozen. Shaded more at the top
 * (title bar) and bottom (captions) than in the middle, so the picture shows
 * while the text on top stays readable.
 */
export const SceneFootage = ({clip, theme, index = 0}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const progress = frame / Math.max(1, durationInFrames);
  const fadeIn = interpolate(frame, [0, 6], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});

  let media;
  if (clip.kind === 'image') {
    // Alternate zoom-in / zoom-out and the drift direction from scene to scene.
    const zoomIn = index % 2 === 0;
    const scale = zoomIn ? 1.06 + 0.14 * progress : 1.2 - 0.14 * progress;
    const drift = (index % 3) - 1; // -1, 0 or 1
    media = (
      <Img
        src={staticFile(clip.file)}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          transform: `scale(${scale}) translate(${drift * 2.5 * progress}%, ${-1.5 * progress}%)`,
        }}
      />
    );
  } else {
    const clipFrames = Math.max(1, Math.floor((clip.seconds ?? 10) * fps) - 1);
    const video = <OffthreadVideo src={staticFile(clip.file)} muted style={{width: '100%', height: '100%', objectFit: 'cover'}} />;
    media = (
      <AbsoluteFill style={{transform: `scale(${1.04 + 0.06 * progress})`}}>
        {clipFrames < durationInFrames ? <Loop durationInFrames={clipFrames}>{video}</Loop> : video}
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill style={{opacity: fadeIn}}>
      {media}
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(180deg, rgba(0,0,0,0.6) 0%, rgba(0,0,0,0.18) 22%, rgba(0,0,0,0.3) 55%, rgba(0,0,0,0.55) 68%, rgba(0,0,0,0.82) 100%), ' +
            `linear-gradient(135deg, ${theme.a}30, ${theme.b}1f)`,
        }}
      />
    </AbsoluteFill>
  );
};

/** Two slow-drifting colour glows over a dark base, plus a faint grid and vignette. */
export const Background = ({theme}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const t = frame / fps;

  const x1 = 28 + 16 * Math.sin(t * 0.35);
  const y1 = 20 + 9 * Math.cos(t * 0.27);
  const x2 = 74 + 13 * Math.cos(t * 0.31);
  const y2 = 80 + 8 * Math.sin(t * 0.23);

  return (
    <AbsoluteFill style={{backgroundColor: theme.bg}}>
      <AbsoluteFill
        style={{
          background:
            `radial-gradient(circle at ${x1}% ${y1}%, ${theme.a}73 0%, transparent 46%), ` +
            `radial-gradient(circle at ${x2}% ${y2}%, ${theme.b}59 0%, transparent 44%)`,
        }}
      />
      <AbsoluteFill
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,0.045) 2px, transparent 2px), ' +
            'linear-gradient(90deg, rgba(255,255,255,0.045) 2px, transparent 2px)',
          backgroundSize: '108px 108px',
          backgroundPosition: `0px ${(t * 14) % 108}px`,
        }}
      />
      <AbsoluteFill
        style={{background: 'radial-gradient(ellipse at 50% 45%, transparent 40%, rgba(0,0,0,0.6) 100%)'}}
      />
    </AbsoluteFill>
  );
};
