import React from 'react';
import {AbsoluteFill, Audio, Sequence, interpolate, staticFile, useVideoConfig} from 'remotion';
import {Background, SceneFootage} from './Background.jsx';
import {backgroundRuns} from './runs.js';
import {Captions} from './Captions.jsx';
import {ProgressBar, TopBar} from './Chrome.jsx';
import {Scene} from './Scenes.jsx';
import {FONT, THEMES} from './theme.js';

export const Short = ({episode, timeline, audioFile, musicFile, musicVolume = 0.07, channel}) => {
  const {fps, durationInFrames} = useVideoConfig();
  const theme = THEMES[episode.theme] ?? THEMES.ocean;

  return (
    <AbsoluteFill style={{backgroundColor: theme.bg, fontFamily: FONT, color: '#fff'}}>
      <Background theme={theme} />

      {backgroundRuns(episode.scenes, timeline.scenes).map((run, r) => {
        const from = Math.round(run.start * fps);
        return (
          <Sequence key={`bg-${r}`} from={from} durationInFrames={Math.max(1, Math.round(run.end * fps) - from)}>
            <SceneFootage clip={run.bg} theme={theme} index={r} />
          </Sequence>
        );
      })}

      {episode.scenes.map((scene, i) => {
        const timing = timeline.scenes[i];
        if (!timing) return null;
        const from = Math.round(timing.start * fps);
        const duration = Math.max(1, Math.round(timing.end * fps) - from);
        return (
          <Sequence key={i} from={from} durationInFrames={duration}>
            <Scene scene={scene} theme={theme} channel={channel} />
          </Sequence>
        );
      })}

      <Captions captions={timeline.captions} theme={theme} />
      <TopBar channel={channel} category={episode.category} theme={theme} />
      <ProgressBar theme={theme} />

      {audioFile ? <Audio src={staticFile(audioFile)} /> : null}
      {musicFile ? (
        <Audio
          src={staticFile(musicFile)}
          loop
          // Quiet under the voice, fading in and out.
          volume={(f) =>
            interpolate(f, [0, 20, durationInFrames - 30, durationInFrames], [0, musicVolume, musicVolume, 0], {
              extrapolateLeft: 'clamp',
              extrapolateRight: 'clamp',
            })
          }
        />
      ) : null}
    </AbsoluteFill>
  );
};
