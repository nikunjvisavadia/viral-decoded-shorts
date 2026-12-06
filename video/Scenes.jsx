import React from 'react';
import {interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {EMOJI_FONT, SAFE, outline} from './theme.js';

// The area between the top bar and the captions, where each scene draws.
const stage = {
  position: 'absolute',
  top: 250,
  left: SAFE.side,
  right: SAFE.side,
  height: SAFE.captionsTop - 250 - 30,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  textAlign: 'center',
  gap: 44,
};

/** 0 -> 1 spring that starts `delay` frames into the scene. */
function useEnter(delay = 0, config = {damping: 14, stiffness: 150, mass: 0.7}) {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return spring({frame: frame - delay, fps, config});
}

/** Fades the scene out over its last few frames so cuts are not harsh. */
function useExit() {
  const frame = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  return interpolate(frame, [durationInFrames - 5, durationInFrames - 1], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
}

const rise = (amount, distance = 60) => ({
  opacity: Math.min(1, amount * 1.3),
  transform: `translateY(${(1 - amount) * distance}px) scale(${0.86 + 0.14 * amount})`,
});

function sizeFor(text, steps) {
  const length = [...String(text)].length;
  for (const [max, size] of steps) if (length <= max) return size;
  return steps[steps.length - 1][1];
}

const headlineSize = (text) => sizeFor(text, [[10, 168], [16, 140], [26, 114], [40, 94], [Infinity, 78]]);

const Emoji = ({children, size = 190, delay = 0}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const enter = useEnter(delay, {damping: 10, stiffness: 160, mass: 0.8});
  const float = Math.sin((frame / fps) * 2.2) * 10;
  if (!children) return null;
  return (
    <div
      style={{
        fontFamily: EMOJI_FONT,
        fontSize: size,
        lineHeight: 1,
        opacity: Math.min(1, enter * 1.5),
        transform: `translateY(${float}px) scale(${0.4 + 0.6 * enter}) rotate(${(1 - enter) * -18}deg)`,
        filter: 'drop-shadow(0 18px 30px rgba(0,0,0,0.45))',
      }}
    >
      {children}
    </div>
  );
};

const Headline = ({text, theme, delay = 0, size}) => {
  const enter = useEnter(delay);
  const bar = useEnter(delay + 6);
  if (!text) return null;
  return (
    <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 30, ...rise(enter)}}>
      <div
        style={{
          fontSize: size ?? headlineSize(text),
          fontWeight: 900,
          lineHeight: 1.03,
          letterSpacing: -1.5,
          textTransform: 'uppercase',
          textWrap: 'balance',
          maxWidth: 940,
          textShadow: outline(4, 'rgba(0,0,0,0.55)'),
        }}
      >
        {text}
      </div>
      <div
        style={{
          width: 260 * bar,
          height: 14,
          borderRadius: 7,
          background: `linear-gradient(90deg, ${theme.a}, ${theme.b})`,
        }}
      />
    </div>
  );
};

/** Scene 1: the on-screen question or claim lands one word at a time. */
const Hook = ({scene, theme}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const words = String(scene.show || '').split(/\s+/).filter(Boolean);
  const size = headlineSize(scene.show);
  return (
    <div style={stage}>
      {scene.bg ? null : <Emoji size={230}>{scene.emoji}</Emoji>}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          columnGap: size * 0.26,
          rowGap: 0,
          maxWidth: 940,
        }}
      >
        {words.map((word, i) => {
          const pop = spring({frame: frame - 6 - i * 4, fps, config: {damping: 11, stiffness: 190, mass: 0.6}});
          const last = i === words.length - 1;
          return (
            <span
              key={i}
              style={{
                fontSize: size,
                fontWeight: 900,
                lineHeight: 1.05,
                letterSpacing: -1.5,
                textTransform: 'uppercase',
                color: last ? theme.accent : '#fff',
                opacity: Math.min(1, pop * 1.5),
                transform: `translateY(${(1 - pop) * 70}px) scale(${0.6 + 0.4 * pop})`,
                textShadow: outline(4, 'rgba(0,0,0,0.55)'),
              }}
            >
              {word}
            </span>
          );
        })}
      </div>
    </div>
  );
};

/** Default scene: an emoji and a short headline. */
const Point = ({scene, theme}) => (
  <div style={stage}>
    {scene.bg ? null : <Emoji>{scene.emoji}</Emoji>}
    <Headline text={scene.show} theme={theme} delay={4} />
  </div>
);

/** One big number with a label under it. */
const Stat = ({scene, theme}) => {
  const enter = useEnter(2, {damping: 9, stiffness: 140, mass: 0.9});
  const label = useEnter(10);
  const size = sizeFor(scene.statValue, [[3, 400], [5, 310], [7, 232], [Infinity, 170]]);
  return (
    <div style={{...stage, gap: 26}}>
      {scene.bg ? null : <Emoji size={130}>{scene.emoji}</Emoji>}
      <div
        style={{
          fontSize: size,
          fontWeight: 900,
          lineHeight: 1,
          letterSpacing: -6,
          whiteSpace: 'nowrap',
          backgroundImage: `linear-gradient(180deg, #ffffff 20%, ${theme.accent} 100%)`,
          WebkitBackgroundClip: 'text',
          backgroundClip: 'text',
          color: 'transparent',
          filter: 'drop-shadow(0 14px 0 rgba(0,0,0,0.35))',
          opacity: Math.min(1, enter * 1.4),
          transform: `scale(${0.5 + 0.5 * enter})`,
        }}
      >
        {scene.statValue}
      </div>
      <div
        style={{
          fontSize: 62,
          fontWeight: 800,
          lineHeight: 1.12,
          textTransform: 'uppercase',
          maxWidth: 860,
          textWrap: 'balance',
          textShadow: outline(3, 'rgba(0,0,0,0.55)'),
          ...rise(label, 40),
        }}
      >
        {scene.statLabel || scene.show}
      </div>
    </div>
  );
};

/** Two or three parallel items that appear one after another. */
const List = ({scene, theme}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const items = scene.items.slice(0, 3);
  // Spread the reveals across the first 60% of the scene, roughly as they are spoken.
  const step = Math.max(8, Math.floor((durationInFrames * 0.6) / Math.max(1, items.length)));
  return (
    <div style={{...stage, gap: 36}}>
      <Headline text={scene.show} theme={theme} size={Math.min(96, headlineSize(scene.show))} />
      <div style={{display: 'flex', flexDirection: 'column', gap: 26, width: '100%', alignItems: 'center'}}>
        {items.map((item, i) => {
          const pop = spring({frame: frame - 10 - i * step, fps, config: {damping: 13, stiffness: 170, mass: 0.6}});
          return (
            <div
              key={i}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 28,
                width: 820,
                padding: '26px 34px',
                borderRadius: 34,
                background: 'rgba(0,0,0,0.45)',
                border: `3px solid ${theme.accent}66`,
                opacity: Math.min(1, pop * 1.4),
                transform: `translateX(${(1 - pop) * -120}px)`,
              }}
            >
              <div
                style={{
                  width: 84,
                  height: 84,
                  borderRadius: 42,
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 46,
                  fontWeight: 900,
                  color: '#000',
                  background: `linear-gradient(135deg, ${theme.b}, ${theme.accent})`,
                }}
              >
                {i + 1}
              </div>
              <div style={{fontSize: 62, fontWeight: 800, lineHeight: 1.1, textAlign: 'left'}}>{item}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/** Last scene: the question for the comments and a follow prompt. */
const Outro = ({scene, theme, channel}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const button = useEnter(14, {damping: 10, stiffness: 150, mass: 0.8});
  const pulse = 1 + 0.035 * Math.sin((frame / fps) * 5);
  return (
    <div style={stage}>
      {scene.bg ? null : <Emoji size={170}>{scene.emoji || '💬'}</Emoji>}
      <Headline text={scene.show} theme={theme} delay={4} />
      <div
        style={{
          padding: '26px 56px',
          borderRadius: 999,
          fontSize: 54,
          fontWeight: 900,
          textTransform: 'uppercase',
          letterSpacing: 1,
          color: '#000',
          background: `linear-gradient(90deg, ${theme.b}, ${theme.accent})`,
          boxShadow: '0 16px 40px rgba(0,0,0,0.45)',
          opacity: Math.min(1, button * 1.4),
          transform: `scale(${(0.6 + 0.4 * button) * pulse})`,
        }}
      >
        Follow {channel?.name ?? ''}
      </div>
    </div>
  );
};

const LAYOUTS = {hook: Hook, point: Point, stat: Stat, list: List, outro: Outro};

export const Scene = ({scene, theme, channel}) => {
  const exit = useExit();
  const Layout = LAYOUTS[scene.layout] ?? Point;
  return (
    <div style={{position: 'absolute', inset: 0, opacity: exit}}>
      <Layout scene={scene} theme={theme} channel={channel} />
    </div>
  );
};
