import React from 'react';
import {spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {SAFE, outline} from './theme.js';

/** Word-by-word captions: a few words at a time, the spoken word highlighted. */
export const Captions = ({captions, theme}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const t = frame / fps;

  const active = captions.find((caption) => t >= caption.start && t < caption.end);
  if (!active) return null;

  const pop = spring({
    frame: (t - active.start) * fps,
    fps,
    config: {damping: 16, stiffness: 240, mass: 0.5},
  });

  return (
    <div
      style={{
        position: 'absolute',
        top: SAFE.captionsTop,
        left: SAFE.side,
        right: SAFE.side,
        height: SAFE.bottom - SAFE.captionsTop,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          columnGap: 34,
          rowGap: 4,
          transform: `scale(${0.9 + 0.1 * pop})`,
          opacity: Math.min(1, pop * 1.4),
        }}
      >
        {active.words.map((word, i) => {
          const speaking = t >= word.start && t < word.end;
          const spoken = t >= word.end;
          return (
            <span
              key={i}
              style={{
                fontSize: 80,
                fontWeight: 900,
                lineHeight: 1.12,
                textTransform: 'uppercase',
                color: speaking ? theme.accent : '#fff',
                opacity: speaking || spoken ? 1 : 0.82,
                transform: `scale(${speaking ? 1.04 : 1})`,
                textShadow: outline(5),
              }}
            >
              {word.text}
            </span>
          );
        })}
      </div>
    </div>
  );
};
