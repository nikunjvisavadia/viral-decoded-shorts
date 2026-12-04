import React from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';
import {SAFE} from './theme.js';

const pill = {
  display: 'flex',
  alignItems: 'center',
  gap: 14,
  padding: '14px 26px',
  borderRadius: 999,
  background: 'rgba(0,0,0,0.42)',
  border: '2px solid rgba(255,255,255,0.16)',
  fontSize: 30,
  fontWeight: 700,
  letterSpacing: 1.5,
  textTransform: 'uppercase',
  whiteSpace: 'nowrap',
};

/** Channel name on the left, topic category on the right. */
export const TopBar = ({channel, category, theme}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const blink = 0.55 + 0.45 * Math.sin((frame / fps) * Math.PI * 2);
  return (
    <div
      style={{
        position: 'absolute',
        top: SAFE.top,
        left: SAFE.side,
        right: SAFE.side,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
      }}
    >
      <div style={pill}>
        <span style={{width: 18, height: 18, borderRadius: 9, background: '#ff3b3b', opacity: blink}} />
        <span>{channel?.name ?? 'Trending'}</span>
      </div>
      {category ? <div style={{...pill, color: theme.accent}}>{category}</div> : null}
    </div>
  );
};

/** Thin bar across the top showing how far through the Short we are. */
export const ProgressBar = ({theme}) => {
  const frame = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  const progress = Math.min(1, frame / Math.max(1, durationInFrames - 1));
  return (
    <div style={{position: 'absolute', top: 0, left: 0, right: 0, height: 12, background: 'rgba(255,255,255,0.12)'}}>
      <div
        style={{
          width: `${progress * 100}%`,
          height: '100%',
          background: `linear-gradient(90deg, ${theme.a}, ${theme.b})`,
        }}
      />
    </div>
  );
};
