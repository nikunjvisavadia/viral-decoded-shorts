#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {DATA_DIR, ROOT, loadConfig} from '../src/config.mjs';

const HELP = `
shorts <command>

  Getting started
    doctor                 check what is set up (and test each free AI once)
    demo                   build the sample Short (no keys needed)

  Automatic (what the scheduled task runs)
    slot                   make and schedule the Short for the posting slot due in the next hour
    status                 today's slots, what was posted, and when the next run is
    schedule [--install]   run "slot" automatically before every posting slot
    unschedule             stop the automatic runs

  By hand
    signals                show what is trending right now (no AI used)
    run [--topic "..."] [--review] [--now]
                           make one Short now (publishes to the next free slot when approval is
                           off; --review stops before upload; --now posts it straight away)
    review                 open the review page to watch, approve or reject
    publish [--id <id>]    upload approved Shorts
    list                   all episodes and their status

  One step at a time
    add <file.json>        import a script you wrote
    build <id>             voice, footage, music and video for an episode
    voice <id> | render <id> | stills <id>
    approve <id> | reject <id>

  Setup
    login                  connect your YouTube channel
    brand                  make the profile picture and banner (saved in brand/)
    test-email             send yourself a test alert
    schedule --github      write the GitHub Actions workflow for the cloud
    cloud-secrets          copy your keys into the GitHub repository's secrets (needs the GitHub CLI)
`;

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[arg.slice(2)] = next;
        i++;
      } else {
        flags[arg.slice(2)] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return {flags, positional};
}

// Everything printed also goes to data/shorts.log, so scheduled runs leave a record.
function log(message = '') {
  console.log(message);
  try {
    fs.mkdirSync(DATA_DIR, {recursive: true});
    fs.appendFileSync(path.join(DATA_DIR, 'shorts.log'), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Logging must never break a run.
  }
}

function needId(positional, command) {
  if (!positional[0]) throw new Error(`Usage: shorts ${command} <id>   (see "shorts list")`);
  return positional[0];
}

const row = (ok, label, hint = '') => log(`${ok === null ? '[optional]' : ok ? '[ok]      ' : '[missing] '} ${label}${hint ? `  - ${hint}` : ''}`);

async function doctor(config, flags) {
  const {availableEntries, testProviders} = await import('../src/llm.mjs');
  const {checkLogin, hasLogin} = await import('../src/youtube.mjs');
  const {scheduleStatus} = await import('../src/schedule.mjs');
  const {formatTime} = await import('../src/pipeline.mjs');
  const {slotInstants, slotTimes} = await import('../src/slots.mjs');
  const {aiImagesConfigured, cloudflareConfigured} = await import('../src/images.mjs');

  const major = Number(process.versions.node.split('.')[0]);
  row(major >= 20, 'Node.js 20 or newer', `found ${process.versions.node}`);
  row(fs.existsSync(path.join(ROOT, 'node_modules', 'remotion')), 'Packages installed', fs.existsSync(path.join(ROOT, 'node_modules', 'remotion')) ? '' : 'run: npm install');

  const entries = availableEntries(config);
  row(entries.length > 0, 'Free AI writer', entries.length ? `${entries.length} model(s) in the chain` : 'add GEMINI_API_KEY to .env (free: https://aistudio.google.com/apikey)');
  if (entries.length && !flags.quick) {
    log('  testing each AI with one tiny request...');
    for (const result of await testProviders(config)) log(`    ${result.ok ? 'ok  ' : 'FAIL'} ${result.label}${result.ok ? '' : `: ${result.detail}`}`);
  }
  const families = new Set(entries.map((e) => e.name));
  if (families.size === 1) row(null, 'A second AI service', 'optional: OPENROUTER_API_KEY or GROQ_API_KEY gives an independent fact-checker and a backup');

  row(Boolean(process.env.YT_API_KEY), 'YouTube API key (trend data)', process.env.YT_API_KEY ? '' : 'optional, but improves trend picks');
  row(Boolean(process.env.YT_CLIENT_ID && process.env.YT_CLIENT_SECRET), 'YouTube upload client', process.env.YT_CLIENT_ID ? '' : 'add YT_CLIENT_ID and YT_CLIENT_SECRET to .env');
  if (hasLogin()) {
    try {
      await checkLogin();
      const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'youtube-token.json'), 'utf8'));
      const expires = saved.refresh_expires_at ? `sign-in expires ${new Date(saved.refresh_expires_at).toUTCString()}: publish the app (README)` : '';
      row(true, 'YouTube channel connected', expires);
    } catch (error) {
      row(false, 'YouTube sign-in', error.message);
    }
  } else {
    row(false, 'YouTube channel connected', 'run: shorts login');
  }

  const {DEFAULT_GEMINI_VOICE} = await import('../src/voice.mjs');
  if (config.voice.engine === 'gemini') {
    const g = {...DEFAULT_GEMINI_VOICE, ...(config.voice.gemini ?? {})};
    row(Boolean(process.env.GEMINI_API_KEY), 'Voice', `Google "${g.voice}" (${g.languageCode}); backup: Kokoro "${config.voice.voice}" on this PC`);
  } else {
    row(true, 'Voice', `${config.voice.engine} "${config.voice.voice}"`);
  }
  const aiPictures = aiImagesConfigured(config.visuals) && (config.visuals?.source ?? 'ai') === 'ai';
  const pictureSources = [
    config.visuals?.space !== '' && (process.env.HF_TOKEN ? 'Hugging Face (with token)' : 'Hugging Face (no token: about 3 a day; add a free HF_TOKEN for more)'),
    cloudflareConfigured() && (config.visuals?.maxCloudflare ?? 4) > 0 && `backup: Cloudflare, up to ${config.visuals?.maxCloudflare ?? 4} per Short`,
  ].filter(Boolean);
  row(aiPictures ? true : null, 'AI pictures (FLUX.1 schnell)', aiPictures ? pictureSources.join('; ') : config.visuals?.source && config.visuals.source !== 'ai' ? `off (visuals.source is "${config.visuals.source}")` : 'off: visuals.space is empty and Cloudflare is not set up');
  row(process.env.PEXELS_API_KEY ? true : null, 'Stock footage (Pexels)', process.env.PEXELS_API_KEY ? (aiPictures ? 'used only if AI pictures fail' : '') : 'optional: free PEXELS_API_KEY from https://www.pexels.com/api/');
  const musicDir = path.resolve(ROOT, config.music?.folder ?? 'music');
  const tracks = fs.existsSync(musicDir) ? fs.readdirSync(musicDir).filter((n) => /\.(mp3|m4a|wav|ogg|aac)$/i.test(n)).length : 0;
  row(tracks ? true : null, 'Background music', tracks ? `${tracks} track(s) in ${path.relative(ROOT, musicDir)}/` : `optional: put tracks in ${path.relative(ROOT, musicDir)}/`);

  const schedule = scheduleStatus();
  row(schedule.installed, 'Automatic runs', schedule.installed ? `next run ${schedule.nextRun} (PC time)` : 'run: shorts schedule --install');

  const times = slotTimes(config);
  const next = slotInstants(times, config.audience.timezone).find((s) => s > new Date());
  log('');
  log(`Channel "${config.channel.name}" | slots ${times.join(', ')} (${config.audience.timezone}) | next slot ${next ? formatTime(next, config) : '-'}`);
  log(`Approval before upload: ${config.safety.requireApproval ? 'ON (nothing posts until you approve)' : 'OFF (posts automatically only if every check passes)'}`);
  log(`This PC's time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);
}

async function status(config) {
  const {listClaims, slotInstants, slotTimes, readClaim} = await import('../src/slots.mjs');
  const {scheduleStatus} = await import('../src/schedule.mjs');
  const {formatTime} = await import('../src/pipeline.mjs');
  const now = new Date();
  const times = slotTimes(config);
  const instants = slotInstants(times, config.audience.timezone, now).filter((s) => s.getTime() > now.getTime() - 20 * 3_600_000);
  log(`Posting slots (${config.audience.timezone}):`);
  for (const slot of instants.slice(0, 8)) {
    const claim = readClaim(slot);
    const state = claim ? claim.status : slot < now ? 'missed (no run)' : 'upcoming';
    const detail = claim?.url ?? claim?.error ?? '';
    log(`  ${formatTime(slot, config).padEnd(24)} ${state.padEnd(16)} ${detail}`);
  }
  const older = listClaims(7).filter((c) => ['failed', 'held'].includes(c.status));
  if (older.length) log(`\n${older.length} slot(s) in the last week were not posted; details in data/slots/.`);
  const schedule = scheduleStatus();
  log(`\nAutomatic runs: ${schedule.installed ? `on, next ${schedule.nextRun} (PC time), last result ${schedule.lastResult}` : 'off (shorts schedule --install)'}`);
  const cooldownFile = path.join(DATA_DIR, 'ai-cooldowns.json');
  if (fs.existsSync(cooldownFile)) {
    const resting = Object.entries(JSON.parse(fs.readFileSync(cooldownFile, 'utf8'))).filter(([, until]) => Date.parse(until) > now.getTime());
    if (resting.length) log(`AI models resting after hitting a free limit: ${resting.map(([id, until]) => `${id} until ${formatTime(new Date(until), config)}`).join(', ')}`);
  }
}

async function main() {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const {flags, positional} = parseArgs(rest);
  if (command === 'help' || command === '--help' || command === '-h') {
    console.log(HELP);
    return;
  }

  const config = loadConfig();
  const pipeline = () => import('../src/pipeline.mjs');
  const store = () => import('../src/store.mjs');

  switch (command) {
    case 'doctor':
      await doctor(config, flags);
      break;

    case 'demo': {
      const episode = await (await pipeline()).makeDemo(config, log);
      log(`\nSample Short ready: data/episodes/${episode.id}/video.mp4`);
      break;
    }

    case 'slot':
      await (await pipeline()).runSlot(config, {log});
      break;

    case 'status':
      await status(config);
      break;

    case 'signals': {
      const {gatherSignals, describeCandidates} = await import('../src/signals.mjs');
      const {readHistory} = await store();
      const recent = readHistory().slice(0, 30).map((h) => h.topic);
      const result = await gatherSignals(config, {recentTopics: recent, log});
      log(`\nTrending now (best first):\n${describeCandidates(result.candidates)}`);
      if (flags.rejected) log(`\nFiltered out:\n${result.rejected.map((r) => `  ${r.title} -> ${r.problem}`).join('\n')}`);
      break;
    }

    case 'trends': {
      const {fetchTrendSignals} = await import('../src/trends.mjs');
      const signals = await fetchTrendSignals(config, {log});
      log(`Rising short videos in ${signals.region} (views per hour since upload):`);
      for (const video of signals.shorts) {
        log(`  ${String(video.viewsPerHour).padStart(9)}/h  ${String(video.seconds).padStart(3)}s  [${video.category}] ${video.title}`);
      }
      break;
    }

    case 'run':
      await (await pipeline()).runDaily(config, {
        topic: typeof flags.topic === 'string' ? flags.topic : '',
        review: Boolean(flags.review),
        now: Boolean(flags.now),
        log,
      });
      break;

    case 'cloud-secrets': {
      const {uploadSecrets} = await import('../src/schedule.mjs');
      const {savedRefreshToken} = await import('../src/youtube.mjs');
      uploadSecrets({savedRefreshToken: savedRefreshToken(), log});
      break;
    }

    case 'test-email': {
      const {sendEmail, emailConfigured} = await import('../src/notify.mjs');
      if (!emailConfigured()) throw new Error('Add GMAIL_USER and GMAIL_APP_PASSWORD to .env first.');
      const ok = await sendEmail({subject: `${config.channel.name}: test alert`, text: 'Alerts are working. You will get an email like this only when a Short fails every attempt.'}, {log});
      if (!ok) process.exitCode = 1;
      break;
    }

    case 'add': {
      if (!positional[0]) throw new Error('Usage: shorts add <file.json>');
      const episode = (await pipeline()).addEpisode(config, path.resolve(positional[0]), log);
      log(`Next: shorts build ${episode.id}`);
      break;
    }

    case 'build': {
      const episode = await (await pipeline()).stepBuild(config, needId(positional, command), log);
      log(`\nReady for review: run "shorts review", or "shorts approve ${episode.id}".`);
      break;
    }

    case 'voice':
      await (await pipeline()).stepVoice(config, needId(positional, command), log);
      break;

    case 'render':
      await (await pipeline()).stepRender(config, needId(positional, command), log);
      break;

    case 'stills': {
      const files = await (await pipeline()).stepStills(config, needId(positional, command), log);
      log(`Saved ${files.length} pictures in ${path.dirname(files[0])}`);
      break;
    }

    case 'list': {
      const episodes = (await store()).listEpisodes();
      if (!episodes.length) log('No episodes yet. Try "shorts demo".');
      for (const episode of episodes) {
        const check = episode.factCheck ? (episode.factCheck.pass ? 'facts ok' : 'FACTS NOT PASSED') : '';
        log(`${episode.status.padEnd(10)} ${episode.id.padEnd(48)} ${check}  ${episode.youtube?.url ?? episode.heldReason ?? ''}`);
      }
      break;
    }

    case 'approve':
    case 'reject': {
      const {loadEpisode, setStatus} = await store();
      const episode = loadEpisode(needId(positional, command));
      if (episode.demo) throw new Error('The sample episode is for testing only and cannot be uploaded.');
      if (!['rendered', 'held'].includes(episode.status)) throw new Error(`Episode is "${episode.status}"; only rendered or held episodes can be reviewed.`);
      if (command === 'approve' && episode.status === 'held') throw new Error('This episode was held because it failed a check and has no video yet. Fix it, then run "shorts build <id>".');
      if (command === 'approve' && episode.factCheck && !episode.factCheck.pass && !flags.force) {
        throw new Error('The fact-check did not pass. Read it in "shorts review", then add --force if you still want to approve.');
      }
      setStatus(episode.id, command === 'approve' ? 'approved' : 'rejected', {reviewedAt: new Date().toISOString()});
      log(`${episode.id} ${command === 'approve' ? 'approved. Run "shorts publish" to upload it.' : 'rejected.'}`);
      break;
    }

    case 'review': {
      const {startReview} = await import('../src/review.mjs');
      const {openInBrowser} = await import('../src/youtube.mjs');
      const server = await startReview({port: flags.port ? Number(flags.port) : 4780});
      console.log(`Review page (only works on this computer):\n\n  ${server.url}\n\nPress Ctrl+C to stop it.`);
      if (!flags['no-open']) openInBrowser(server.url);
      break;
    }

    case 'login': {
      const {login} = await import('../src/youtube.mjs');
      await login({log: console.log});
      break;
    }

    case 'publish':
      await (await pipeline()).stepPublish(config, {id: typeof flags.id === 'string' ? flags.id : '', log});
      break;

    case 'schedule': {
      const {githubWorkflow, installSchedule, runTimes, TASK_NAME} = await import('../src/schedule.mjs');
      const {formatTime} = await pipeline();
      const runs = runTimes(config);
      const pcTime = (d) => d.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
      if (flags.github) {
        const file = path.join(ROOT, '.github', 'workflows', 'shorts.yml');
        fs.mkdirSync(path.dirname(file), {recursive: true});
        const scheduled = !flags['manual-only'];
        fs.writeFileSync(file, githubWorkflow(config, {scheduled}));
        log(`Wrote ${path.relative(ROOT, file)}: ${scheduled ? `automatic runs for ${runs.length} slots` : 'manual runs only'}.`);
      } else if (flags.install) {
        installSchedule(config);
        log(`Scheduled "${TASK_NAME}": ${runs.length} runs a day. The PC must be on (or able to wake) at those times.`);
      } else {
        console.log(`This would add one Windows scheduled task, "${TASK_NAME}", that wakes the PC and makes one Short before each slot:\n`);
        for (const {slot, run} of runs) {
          console.log(`  slot ${slot} ${config.audience.timezone}: runs at ${formatTime(run, config).split(', ').pop()} there (${pcTime(run)} on this PC's clock)`);
        }
        console.log('\nRun "shorts schedule --install" to add it.');
      }
      break;
    }

    case 'unschedule': {
      const {removeSchedule} = await import('../src/schedule.mjs');
      removeSchedule();
      log('Automatic runs removed.');
      break;
    }

    case 'brand': {
      const {renderBrand} = await import('../src/render.mjs');
      log(`Making the channel artwork for "${config.channel.name}"...`);
      const files = await renderBrand({config, outDir: path.join(ROOT, 'brand'), log});
      log(`Saved ${files.length} files in ${path.dirname(files[0])}`);
      break;
    }

    default:
      console.log(`Unknown command "${command}".\n${HELP}`);
      process.exitCode = 1;
  }
}

main().catch((error) => {
  log(`Error: ${error.message}`);
  process.exitCode = 1;
});
