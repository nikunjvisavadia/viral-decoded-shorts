// One look, five colour moods. The format stays fixed so the channel is
// recognisable whatever the topic; only the palette follows the subject.
export const THEMES = {
  ember: {bg: '#140907', a: '#ff5a36', b: '#ffb347', accent: '#ffd166'},
  ocean: {bg: '#05111f', a: '#1e7bff', b: '#00d4ff', accent: '#7ef9ff'},
  neon: {bg: '#0c0619', a: '#a21bff', b: '#ff2e93', accent: '#f9f871'},
  forest: {bg: '#05140c', a: '#12b85a', b: '#a3e635', accent: '#eaff8f'},
  royal: {bg: '#0a0a20', a: '#4f46e5', b: '#f59e0b', accent: '#fde68a'},
};

import {loadFont} from '@remotion/google-fonts/Inter';

// Inter is loaded from Google Fonts so the video looks the same on Windows and
// on the Linux cloud runner (which has no Segoe UI). Rendering waits for it.
const {fontFamily} = loadFont('normal', {weights: ['500', '600', '700', '800', '900'], subsets: ['latin', 'latin-ext']});

export const FONT = `${fontFamily}, "Segoe UI", "Noto Sans", Arial, sans-serif`;
export const EMOJI_FONT = '"Segoe UI Emoji", "Noto Color Emoji", "Apple Color Emoji", sans-serif';

// Shorts overlays its own buttons and title on the right edge and the bottom
// fifth of the screen, so nothing important is drawn there.
export const SAFE = {side: 70, top: 110, captionsTop: 1270, bottom: 1540};

/** A black outline built from shadows; works on any text in any browser. */
export function outline(px, colour = 'rgba(0,0,0,0.9)') {
  const steps = [];
  for (let angle = 0; angle < 360; angle += 30) {
    const x = (Math.cos((angle * Math.PI) / 180) * px).toFixed(1);
    const y = (Math.sin((angle * Math.PI) / 180) * px).toFixed(1);
    steps.push(`${x}px ${y}px 0 ${colour}`);
  }
  steps.push(`0 ${px * 2}px ${px * 3}px rgba(0,0,0,0.45)`);
  return steps.join(', ');
}
