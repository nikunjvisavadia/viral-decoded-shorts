// Windows Task Scheduler: one task that wakes the PC about an hour before each
// posting slot and runs "shorts slot", hidden (no console window pops up).
// Trigger times are written in UTC, so they stay tied to the channel's time
// zone whatever time zone (or daylight-saving rule) the PC itself uses.

import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {DATA_DIR, ROOT} from './config.mjs';
import {slotInstants, slotTimes} from './slots.mjs';

const CLI = path.join(ROOT, 'bin', 'shorts.mjs');
export const TASK_NAME = 'TrendShorts Slots';
const OLD_TASKS = ['TrendShorts Daily', 'TrendShorts Publish'];

const xmlEscape = (s) => String(s).replace(/[<>&'"]/g, (c) => ({'<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;'})[c]);

/** One daily run per slot, `leadMinutes` before it. */
export function runTimes(config, now = new Date()) {
  const lead = config.pipeline?.leadMinutes ?? 60;
  const times = slotTimes(config);
  if (!times.length) throw new Error('No posting slots are set (publish.slots in config.json).');
  // Yesterday's slots: a daily trigger whose start date has passed fires every day from now on.
  const instants = slotInstants(times, config.audience.timezone, now).slice(0, times.length);
  return instants.map((slot, i) => ({slot: times[i], run: new Date(slot.getTime() - lead * 60_000)}));
}

export function taskXml(config, {node = process.execPath, now = new Date()} = {}) {
  const triggers = runTimes(config, now)
    .map(
      ({run}) => `    <CalendarTrigger>
      <StartBoundary>${run.toISOString().replace(/\.\d{3}Z$/, 'Z')}</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>
    </CalendarTrigger>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>TrendShorts: about an hour before each posting slot, makes one Short and schedules it on YouTube.</Description>
  </RegistrationInfo>
  <Triggers>
${triggers}
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>true</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>true</WakeToRun>
    <ExecutionTimeLimit>PT1H30M</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>conhost.exe</Command>
      <Arguments>--headless "${xmlEscape(node)}" "${xmlEscape(CLI)}" slot</Arguments>
      <WorkingDirectory>${xmlEscape(ROOT)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

function schtasks(args) {
  return spawnSync('schtasks', args, {encoding: 'utf8'});
}

export function installSchedule(config) {
  if (process.platform !== 'win32') throw new Error('Scheduling is only implemented for Windows Task Scheduler.');
  const file = path.join(DATA_DIR, 'trendshorts-task.xml');
  fs.mkdirSync(DATA_DIR, {recursive: true});
  // Task Scheduler expects UTF-16 with a byte-order mark.
  fs.writeFileSync(file, Buffer.from(`﻿${taskXml(config)}`, 'utf16le'));
  const result = schtasks(['/Create', '/F', '/TN', TASK_NAME, '/XML', file]);
  if (result.status !== 0) throw new Error(`Could not create the scheduled task: ${(result.stderr || result.stdout).trim()}`);
  for (const old of OLD_TASKS) schtasks(['/Delete', '/F', '/TN', old]);
}

/**
 * GitHub's cron lines (UTC). Two triggers per slot, at odd minutes: GitHub may
 * start scheduled runs late or drop one at busy times, and the second trigger
 * simply finds the slot done and stops.
 */
export function githubCrons(config) {
  const byTime = new Map();
  for (const {run} of runTimes(config)) {
    for (const offset of [-3, 17]) {
      const t = new Date(run.getTime() + offset * 60_000);
      const key = `${t.getUTCMinutes()} ${t.getUTCHours()} * * *`;
      byTime.set(key, `${t.getUTCHours() * 60 + t.getUTCMinutes()}`);
    }
  }
  return [...byTime.keys()].sort((a, b) => Number(byTime.get(a)) - Number(byTime.get(b)));
}

const SECRETS = [
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'GROQ_API_KEY',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_API_TOKEN',
  'HF_TOKEN',
  'PEXELS_API_KEY',
  'YT_API_KEY',
  'YT_CLIENT_ID',
  'YT_CLIENT_SECRET',
  'YT_REFRESH_TOKEN',
  'GMAIL_USER',
  'GMAIL_APP_PASSWORD',
  'ALERT_EMAIL',
];
export const CLOUD_SECRETS = SECRETS;

/**
 * The GitHub Actions workflow that runs the pipeline in the cloud.
 * `scheduled: false` leaves out the automatic timings (manual runs only), for testing.
 */
export function githubWorkflow(config, {scheduled = true} = {}) {
  const crons = scheduled
    ? `  schedule:\n${githubCrons(config)
        .map((cron) => `    - cron: '${cron}'`)
        .join('\n')}\n`
    : '  # Automatic timings are off: run "node bin/shorts.mjs schedule --github" to turn them on.\n';
  const env = SECRETS.map((name) => `      ${name}: \${{ secrets.${name} }}`).join('\n');
  return `# Made by "node bin/shorts.mjs schedule --github" from the slots in config.json.
# Re-run that command after changing the slots.
name: Shorts

on:
${crons}  workflow_dispatch:
    inputs:
      mode:
        description: 'slot = the Short for the next posting slot; now = make one and post it straight away; review = make one, do not post, keep the video to download'
        type: choice
        options: [slot, now, review]
        default: slot

permissions:
  contents: write

# One run at a time; a second trigger for the same slot waits, then finds it done.
concurrency:
  group: shorts
  cancel-in-progress: false

jobs:
  short:
    runs-on: ubuntu-latest
    timeout-minutes: 110
    env:
${env}
      RETRY_URL: \${{ github.server_url }}/\${{ github.repository }}/actions/workflows/shorts.yml
      ACTIONS_RUN_URL: \${{ github.server_url }}/\${{ github.repository }}/actions/runs/\${{ github.run_id }}
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm

      # The voice model's runtime would otherwise try to download graphics-card
      # (CUDA) add-ons, which the runner has no use for.
      - run: npm ci --no-fund --no-audit --onnxruntime-node-install-cuda=skip

      - name: Reuse the voice, speech-recognition and render-browser downloads from earlier runs
        uses: actions/cache@v4
        with:
          path: |
            node_modules/@huggingface/transformers/.cache
            node_modules/.remotion
          key: trendshorts-models-\${{ runner.os }}-v2

      # The pipeline's memory (topics covered, slot results, episode notes) lives
      # on the "state" branch, so runs never repeat a story or double-post.
      - name: Load saved state
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          url="https://x-access-token:\${GH_TOKEN}@github.com/\${GITHUB_REPOSITORY}.git"
          if git ls-remote --exit-code --heads "$url" state > /dev/null 2>&1; then
            git clone --quiet --depth 1 --branch state "$url" data
          else
            mkdir -p data
            git -C data init --quiet -b state
            git -C data remote add origin "$url"
          fi

      - name: Make the Short
        run: node bin/shorts.mjs \${{ github.event.inputs.mode == 'now' && 'run --now' || github.event.inputs.mode == 'review' && 'run --review' || 'slot' }}

      - name: Keep the review video for 3 days
        if: always() && github.event.inputs.mode == 'review'
        uses: actions/upload-artifact@v4
        with:
          name: review-video
          path: data/episodes/*/video.mp4
          retention-days: 3
          if-no-files-found: ignore

      - name: Save state
        if: always()
        run: |
          if [ ! -d data/.git ]; then echo "Nothing to save (the run stopped before loading state)."; exit 0; fi
          cd data
          printf '%s\\n' '*.mp4' '*.wav' '*.png' '*.jpg' 'assets/' 'stills/' 'youtube-token.json' '*.xml' > .gitignore
          if [ -f shorts.log ]; then tail -n 4000 shorts.log > shorts.log.tmp && mv shorts.log.tmp shorts.log; fi
          git add -A
          if ! git diff --cached --quiet; then
            git -c user.name="shorts-bot" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" commit --quiet -m "state $(date -u +%Y-%m-%dT%H:%MZ)"
            git push --quiet origin HEAD:state
          fi
`;
}

/** Copies the keys from .env (and the saved YouTube sign-in) into the repository's secrets with the GitHub CLI. */
export function uploadSecrets({savedRefreshToken, log = () => {}}) {
  const values = {...Object.fromEntries(SECRETS.map((name) => [name, process.env[name] ?? '']))};
  if (!values.YT_REFRESH_TOKEN && savedRefreshToken) values.YT_REFRESH_TOKEN = savedRefreshToken;
  const done = [];
  for (const [name, value] of Object.entries(values)) {
    if (!value) continue;
    // The value goes in on stdin, so it never appears in a command line or log.
    const result = spawnSync('gh', ['secret', 'set', name], {input: value, encoding: 'utf8'});
    if (result.error) throw new Error(`The GitHub CLI (gh) is not installed or not on PATH: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`Could not save the ${name} secret: ${(result.stderr || result.stdout).trim()}`);
    done.push(name);
  }
  log(`Saved ${done.length} secrets: ${done.join(', ')}`);
  return done;
}

export function removeSchedule() {
  for (const name of [TASK_NAME, ...OLD_TASKS]) schtasks(['/Delete', '/F', '/TN', name]);
}

/** {installed, nextRun, lastRun, lastResult} from Task Scheduler. */
export function scheduleStatus() {
  if (process.platform !== 'win32') return {installed: false};
  const result = schtasks(['/Query', '/TN', TASK_NAME, '/V', '/FO', 'LIST']);
  if (result.status !== 0) return {installed: false};
  const field = (label) => new RegExp(`^${label}:\\s*(.+)$`, 'mi').exec(result.stdout)?.[1]?.trim() ?? '';
  return {
    installed: true,
    nextRun: field('Next Run Time'),
    lastRun: field('Last Run Time'),
    lastResult: field('Last Result'),
  };
}
