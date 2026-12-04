import React from 'react';
import {Composition} from 'remotion';
import {Avatar, Banner} from './Brand.jsx';
import {Short} from './Short.jsx';
import {previewProps} from './preview.js';

const FPS = 30;

export const Root = () => (
  <>
    <Composition
      id="Short"
      component={Short}
      width={1080}
      height={1920}
      fps={FPS}
      durationInFrames={FPS * 10}
      defaultProps={previewProps}
      // The video is exactly as long as its narration.
      calculateMetadata={({props}) => ({
        durationInFrames: Math.max(FPS, Math.ceil((props.timeline?.totalSeconds ?? 10) * FPS)),
      })}
    />
    {/* Channel artwork, rendered as single still images by "shorts brand". */}
    <Composition
      id="Avatar"
      component={Avatar}
      width={800}
      height={800}
      fps={FPS}
      durationInFrames={1}
      defaultProps={{channel: previewProps.channel}}
    />
    <Composition
      id="Banner"
      component={Banner}
      width={2560}
      height={1440}
      fps={FPS}
      durationInFrames={1}
      defaultProps={{channel: previewProps.channel}}
    />
  </>
);
