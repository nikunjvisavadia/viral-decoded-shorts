import React from 'react';
import {AbsoluteFill, Loop, OffthreadVideo, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';

/**
 * A stock-footage clip behind one scene: slowly zooming, darkened and tinted
 * with the theme so the text on top always stays readable.
 */
export const SceneFootage = ({clip, theme}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const clipFrames = Math.max(1, Math.floor((clip.seconds ?? 10) * fps) - 1);
  const zoom = 1.04 + 0.08 * (frame / Math.max(1, durationInFrames));
  const fadeIn = interpolate(frame, [0, 6], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const video = <OffthreadVideo src={staticFile(clip.file)} muted style={{width: '100%', height: '100%', objectFit: 'cover'}} />;
  return (
    <AbsoluteFill style={{opacity: fadeIn}}>
      <AbsoluteFill style={{transform: `scale(${zoom})`}}>
        {clipFrames < durationInFrames ? <Loop durationInFrames={clipFrames}>{video}</Loop> : video}
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          background:
            'linear-gradient(180deg, rgba(0,0,0,0.62) 0%, rgba(0,0,0,0.38) 38%, rgba(0,0,0,0.5) 62%, rgba(0,0,0,0.78) 100%), ' +
            `linear-gradient(135deg, ${theme.a}40, ${theme.b}26)`,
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
