// Props used by "npm run studio" so the design can be previewed without a real episode.
import sample from '../samples/sample-episode.json';
import {estimateTimeline} from '../src/timeline.mjs';

export const previewProps = {
  episode: sample,
  timeline: estimateTimeline(sample),
  audioFile: null,
  channel: {name: 'Viral Decoded', tagline: 'What is trending and why, in under a minute'},
};
