/**
 * Neighbouring scenes with the same background picture or clip become one run,
 * so the picture keeps moving across the scene change instead of restarting.
 * Returns [{bg, start, end}] in seconds.
 */
export function backgroundRuns(scenes, timings) {
  const runs = [];
  scenes.forEach((scene, i) => {
    const timing = timings[i];
    if (!scene.bg || !timing) return;
    const last = runs.at(-1);
    if (last && last.bg.file === scene.bg.file && last.lastIndex === i - 1) {
      last.end = timing.end;
      last.lastIndex = i;
    } else {
      runs.push({bg: scene.bg, start: timing.start, end: timing.end, lastIndex: i});
    }
  });
  return runs.map(({bg, start, end}) => ({bg, start, end}));
}
