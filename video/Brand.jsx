// Channel artwork: the profile picture and the banner. Rendered as still images
// by "shorts brand", using the channel name and tagline from config.json.
import React from 'react';
import {AbsoluteFill} from 'remotion';
import {FONT} from './theme.js';

export const BRAND = {bg: '#070b1a', a: '#2f6bff', b: '#00e0ff', hot: '#ff2e93', accent: '#ffd166'};

const Backdrop = ({grid}) => (
  <AbsoluteFill style={{backgroundColor: BRAND.bg}}>
    <AbsoluteFill
      style={{
        background:
          `radial-gradient(circle at 20% 15%, ${BRAND.a}b3 0%, transparent 55%), ` +
          `radial-gradient(circle at 82% 88%, ${BRAND.hot}73 0%, transparent 52%)`,
      }}
    />
    <AbsoluteFill
      style={{
        backgroundImage:
          'linear-gradient(rgba(255,255,255,0.05) 2px, transparent 2px), ' +
          'linear-gradient(90deg, rgba(255,255,255,0.05) 2px, transparent 2px)',
        backgroundSize: `${grid}px ${grid}px`,
      }}
    />
  </AbsoluteFill>
);

/** The mark: a rising trend line held between two brackets ("a trend, decoded"). */
export const Mark = ({size}) => (
  <svg width={size} height={size} viewBox="0 0 400 400" style={{display: 'block'}}>
    <defs>
      <linearGradient id="trend" gradientUnits="userSpaceOnUse" x1="100" y1="280" x2="300" y2="130">
        <stop offset="0" stopColor="#ffffff" />
        <stop offset="1" stopColor={BRAND.b} />
      </linearGradient>
    </defs>
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d="M98 64 H48 V336 H98" stroke={BRAND.accent} strokeWidth="28" />
      <path d="M302 64 H352 V336 H302" stroke={BRAND.accent} strokeWidth="28" />
      <polyline points="108,272 166,206 214,242 288,142" stroke="url(#trend)" strokeWidth="36" />
      <polyline points="232,138 290,138 290,196" stroke="url(#trend)" strokeWidth="36" />
    </g>
  </svg>
);

/** 800 x 800. YouTube crops it to a circle, so the mark stays well inside. */
export const Avatar = () => (
  <AbsoluteFill style={{alignItems: 'center', justifyContent: 'center'}}>
    <Backdrop grid={100} />
    <div style={{position: 'relative', filter: 'drop-shadow(0 18px 28px rgba(0,0,0,0.55))'}}>
      <Mark size={520} />
    </div>
  </AbsoluteFill>
);

function nameSize(name) {
  const length = [...String(name)].length;
  if (length <= 10) return 128;
  if (length <= 13) return 104;
  if (length <= 16) return 88;
  return 72;
}

/**
 * 2560 x 1440. Phones show only the middle 1235 x 338 of a banner, so the name
 * and tagline live inside that box; the rest is background for TVs and desktops.
 */
export const Banner = ({channel}) => (
  <AbsoluteFill style={{fontFamily: FONT, color: '#fff', alignItems: 'center', justifyContent: 'center'}}>
    <Backdrop grid={128} />
    <div
      style={{
        position: 'relative',
        width: 1235,
        height: 338,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 46,
      }}
    >
      <div style={{filter: 'drop-shadow(0 12px 20px rgba(0,0,0,0.5))'}}>
        <Mark size={216} />
      </div>
      <div style={{display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 16}}>
        <div
          style={{
            fontSize: nameSize(channel.name),
            fontWeight: 900,
            lineHeight: 1,
            letterSpacing: -2,
            textTransform: 'uppercase',
            whiteSpace: 'nowrap',
            textShadow: '0 8px 24px rgba(0,0,0,0.45)',
          }}
        >
          {channel.name}
        </div>
        {channel.tagline ? (
          <div style={{fontSize: 36, fontWeight: 600, whiteSpace: 'nowrap', color: 'rgba(255,255,255,0.88)'}}>
            {channel.tagline}
          </div>
        ) : null}
        <div
          style={{
            marginTop: 6,
            padding: '8px 22px',
            borderRadius: 999,
            fontSize: 26,
            fontWeight: 800,
            letterSpacing: 2,
            textTransform: 'uppercase',
            color: '#000',
            background: `linear-gradient(90deg, ${BRAND.b}, ${BRAND.accent})`,
          }}
        >
          A new Short every day
        </div>
      </div>
    </div>
  </AbsoluteFill>
);
