# TrendShorts

Makes and posts four YouTube Shorts a day about what is trending in India, each one built about an hour before it goes live, using only free services.

```
 about 1 hour before each slot (09:00, 13:00, 18:00, 21:00 IST), Windows wakes the PC and runs "shorts slot":

 1. Trends     Google Trends + Google News (top, entertainment, tech, sports, science)
               + Wikipedia most-read in India + rising YouTube videos         free, ~3 s
 2. Filter     drops deaths, tragedy, politics, religion, health, money, astrology,
               and anything covered in the last 4 days                         no AI
 3. Pick       free AI ranks the 3 best stories that will stay hot for 12-24 h
 4. Facts      Bing News articles + full text (Jina Reader) + Wikipedia        free, ~9 s
 5. Write      free AI writes the script from those facts only
 6. Check      a DIFFERENT free AI checks every claim against the same facts;
               one rewrite if needed; failing that, the next story is tried
 7. Voice      Google speech AI, Indian English (one request per Short);       ~1 min
               Whisper on this PC finds where each scene starts
 8. Pictures   an AI picture for every scene (Hugging Face, Cloudflare as backup)
               + a track from music/                                            ~1 min
 9. Render     Remotion, 1080x1920                                             ~2-4 min
10. Upload     YouTube API, scheduled for the slot                              ~1 min
```

Nothing is posted unless the script passed the fact-check and the safety filter. A run that fails leaves the slot empty and says why in `shorts status`; it never posts something unchecked.

It does **not** copy or re-upload anyone's video. Trends only tell it what people are curious about; script, voice and visuals are made from scratch, and every fact comes from news articles that are linked in the description.

## What is free, and what each key does

| Part | Service | Cost | Key in `.env` |
|---|---|---|---|
| Script writer and fact-checker | Google Gemini API (`gemini-4-hydrogen`, backups `gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemma-4-31b-it`) | free tier, no card | `GEMINI_API_KEY` (**required**) |
| Backup and independent checker | OpenRouter free models (about 50 requests/day) | free, no card | `OPENROUTER_API_KEY` (recommended) |
| More backups | Groq free tier | free | `GROQ_API_KEY` (optional) |
| AI pictures (one per scene) | FLUX.1 [schnell] (pictures may be used commercially) on Hugging Face: works without a key, but only about 3 pictures a day per internet address; a free Hugging Face token allows many more | free, no card | `HF_TOKEN` (recommended) |
| Backup AI pictures (up to 4 per Short) | the same model on Cloudflare Workers AI; its daily allowance is shared with your other project | free daily allowance, no card | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (optional) |
| Trend data | YouTube Data API | free | `YT_API_KEY` |
| Upload | YouTube Data API | free | `YT_CLIENT_ID`, `YT_CLIENT_SECRET` |
| News, full text, Wikipedia, Google Trends | public feeds | free | none |
| Voice | Google Gemini speech models, voice `Kore` with an Indian English accent (free tier: about 10 requests a day per model; each Short uses one) | free, same key | `GEMINI_API_KEY` |
| Backup voice | Kokoro `hf_alpha` (Indian female), on this PC, used for a whole Short when Google's free limit is used up | free | none |
| Scene timing | Whisper speech recognition, on this PC | free | none |
| Stock footage (only when AI pictures are unavailable) | Pexels API | free, no card | `PEXELS_API_KEY` (optional) |
| Music | tracks you download into `music/` | free | none |
| Rendering | Remotion (free for individuals and companies of up to 3 people) | free | none |
| Scheduler | Windows Task Scheduler | free | none |

When one AI's free daily quota runs out, the next one in the chain is used automatically, and the exhausted one rests until its quota resets (Gemini: midnight Pacific time).

Things to know about the free tiers:

- Google publishes no fixed free limits for Gemini anymore; you can see yours at <https://aistudio.google.com/rate-limit>. Each model has its own quota, which is why the chain lists several.
- On Gemini's free tier, Google may use prompts and answers to improve its products. Nothing personal is ever sent: only public news and the script.
- OpenRouter's free models only work if your OpenRouter privacy settings allow free models.
- Paid Claude is still supported but is not in the chain; add `{"name": "claude"}` to `llm.providers` only if you want to pay for it.

## Setup

```powershell
node bin/shorts.mjs doctor
```
shows what is still missing, and sends each AI one tiny test request.

1. **Gemini key (required, free):** sign in at <https://aistudio.google.com/apikey>, click **Create API key**, and paste it after `GEMINI_API_KEY=` in `.env`.
2. **OpenRouter key (recommended, free):** <https://openrouter.ai/settings/keys> → **Create key** → `OPENROUTER_API_KEY=`. In <https://openrouter.ai/settings/privacy>, allow free models.
3. **AI pictures (free):** the script writer describes a picture for every scene, and FLUX.1 [schnell] draws one per scene (never real people, logos or written words). Each picture slowly zooms and drifts behind the text. The pictures come from the official FLUX.1 [schnell] page on Hugging Face, which needs no key, but without one it allows only about 3 pictures a day per internet address. **Recommended:** make a free account at <https://huggingface.co/join>, open <https://huggingface.co/settings/tokens>, click **Create new token**, choose **Read**, and paste it after `HF_TOKEN=` in `.env` (and upload it with `node bin/shorts.mjs cloud-secrets`).
   **Backup (optional):** Cloudflare Workers AI draws up to 4 pictures for a Short when Hugging Face cannot (`visuals.maxCloudflare`). Sign up at <https://dash.cloudflare.com> (no card), open **AI → Workers AI → Use REST API**, copy the **Account ID** into `CLOUDFLARE_ACCOUNT_ID=`, click **Create a Workers AI API Token**, and paste the token into `CLOUDFLARE_API_TOKEN=`. Its free daily allowance (10,000 "neurons", about 58 per picture) is shared by everything on that Cloudflare account.
   The first four pictures are spread over the whole Short, so if the free limits run out part-way, the scenes without a picture of their own reuse the one before, and the Short still posts. These Shorts are marked on YouTube as containing AI-made content, as YouTube requires. Set `visuals.source` to `"stock"` in `config.json` to turn AI pictures off.
   **Pexels key (optional, free):** <https://www.pexels.com/api/> → `PEXELS_API_KEY=`. Used only when AI pictures are unavailable. Without either, Shorts use the animated background.
4. **Music (optional):** in YouTube Studio → **Audio library**, filter for **Attribution not required**, download 10-30 tracks and put them in a `music` folder here. One is picked at random for each Short, very quietly under the voice.
5. **YouTube sign-in that does not expire:** while the Google app is in "Testing", the sign-in stops working after 7 days. In the Google Cloud Console open **Google Auth Platform → Branding**, fill in every required field, then **Audience → Publish app**, then run `node bin/shorts.mjs login` once more.
6. **Turn on the automatic runs:**
   ```powershell
   node bin/shorts.mjs schedule --install
   ```
   This adds one Windows scheduled task that wakes the PC about an hour before each slot. The PC must be plugged in and signed in (locked is fine). For it to wake from sleep, Windows must allow wake timers: **Settings → System → Power → (Edit power plan) → Advanced → Sleep → Allow wake timers → Enable**. The task runs hidden; no window appears.

`node bin/shorts.mjs unschedule` stops it.

## When a Short fails

Each slot gets up to 4 attempts (`pipeline.maxAttempts`), as long as there is time before the slot. Failed uploads are retried with the same video; busy AI services get a longer pause. If every attempt fails, the slot is skipped (the next one runs as normal) and you get an email explaining why, with a link to post a fresh Short straight away.

Email alerts use your own Gmail: put your address and a Gmail App Password (<https://myaccount.google.com/apppasswords>, needs 2-Step Verification) in `GMAIL_USER` and `GMAIL_APP_PASSWORD`, then check with:

```powershell
node bin/shorts.mjs test-email
```

## Running in the cloud (GitHub Actions) instead of on this PC

GitHub runs `.github/workflows/shorts.yml` twice before each slot (the second run finds the slot done and stops). The pipeline's memory (topics covered, slot results, episode notes, logs) is saved on the repository's `state` branch between runs. Your keys go in the repository's **Secrets**, never in the code.

1. Create a **public** repository and push this project to it (public repositories get unlimited free Actions minutes).
2. Add the secrets: `node bin/shorts.mjs cloud-secrets` copies every key from `.env`, plus your saved YouTube sign-in as `YT_REFRESH_TOKEN`, using the GitHub CLI. Or add them by hand under **Settings → Secrets and variables → Actions**.
3. After changing `publish.slots`, run `node bin/shorts.mjs schedule --github` and push, so the cloud timings follow.
4. Turn off the PC schedule (`node bin/shorts.mjs unschedule`) so the two never both post.

To post one now from your phone: open the repository's **Actions → Shorts → Run workflow**, choose `now`.

### Reliable timing with cron-job.org (free)

GitHub's own scheduler can start runs late or skip them, especially for new repositories. A free outside timer that starts the workflow at exact times fixes that; GitHub's schedule stays as a backup, and the per-slot records stop a slot being posted twice.

1. **GitHub token that can only start this workflow:** <https://github.com/settings/personal-access-tokens/new>. Name it `viral-decoded timer`, choose the longest expiration offered, **Only select repositories →** `viral-decoded-shorts`, then **Repository permissions → Actions: Read and write**. Generate it and copy it (it starts with `github_pat_`).
2. **Timer:** create a free account at <https://cron-job.org> and add a cron job:
   - URL: `https://api.github.com/repos/<your-user>/viral-decoded-shorts/actions/workflows/shorts.yml/dispatches`
   - Schedule: every day at 07:57, 11:57, 16:57 and 19:57, time zone **Asia/Kolkata** (one hour before each slot; change these if you change the slots)
   - Advanced → Request method: **POST**
   - Headers: `Authorization: Bearer <your token>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `Content-Type: application/json`
   - Request body: `{"ref":"main","inputs":{"mode":"slot"}}`
3. Use **Test run**: a response of **204** means GitHub accepted it, and a new run appears under **Actions**.

Things to know: GitHub's terms say its free runners are for building and testing the repository's own software, so a daily video job is a grey area; scheduled runs can start some minutes late at busy times (the one-hour head start absorbs that); GitHub pauses scheduled workflows in repositories with no activity for 60 days and emails you first (one click re-enables them); `music/` is not uploaded, because those tracks are licensed to you and not for a public repository.

## Daily use

There is nothing to do. To see what happened:

```powershell
node bin/shorts.mjs status
```

Other useful commands:

| Command | What it does |
|---|---|
| `shorts signals` | what is trending right now (add `--rejected` to see what was filtered out) |
| `shorts run --topic "..."` | make one Short now about a topic you choose; it takes the next free slot |
| `shorts review` | watch every Short, see its sources and fact-check, approve or reject held ones |
| `shorts list` | all episodes |

Every run is logged in `data/shorts.log`, and each slot's story is in `data/slots/`.

## Settings (`config.json`)

| Setting | What it does |
|---|---|
| `publish.slots` | posting times in India time. Fewer or more slots = fewer or more Shorts a day. |
| `publish.hashtags` / `publish.maxHashtags` | the channel's own hashtags, added to every description after the story's own and its category's (plus `#Shorts`). At most 15 in all: YouTube ignores every hashtag on a video that has too many. |
| `visuals.maxImages` / `visuals.maxCloudflare` | AI pictures per Short (10 = one per scene) and how many of them may come from Cloudflare. |
| `pipeline.leadMinutes` | how long before a slot the run starts (60). Making a Short takes 5-10 minutes. |
| `pipeline.maxLateMinutes` | a Short finished this late after its slot is not posted (20). |
| `pipeline.topicAttempts` | stories tried per slot before giving up (3). |
| `safety.requireApproval` | `true` = nothing posts until you approve it in `shorts review` (the schedule then only prepares videos). |
| `safety.avoidTopics` | subjects the AI must never pick. |
| `llm.providers` | the AI chain, in order. Entries without a key are skipped. |
| `evidence.*` | how many news articles feed each script. |
| `voice.engine` | `gemini` (Google's voice, default), `kokoro` (on this PC), or `sapi` (Windows). |
| `voice.gemini.voice` / `voice.gemini.style` | Google's narrator (`Kore`; others: `Aoede`, `Puck`, `Charon`, ...) and how it should sound (accent, energy, pace). |
| `voice.voice` | the Kokoro narrator, used when `voice.engine` is `kokoro` or as the backup: `hf_alpha` (Indian female, default), `hm_omega` (Indian male), `af_heart` (American), `bf_emma` (British), ... |
| `stock.maxClips` / `music.volume` | footage clips per Short, music loudness. |
| `channel.name` | shown in every video; `shorts brand` remakes the profile picture and banner. |

## Staying inside YouTube's rules

- **Four a day is a choice with risk.** YouTube's "inauthentic content" policy targets mass-produced, repetitive uploads. What protects this channel is that each Short is a different real story, written from fresh sources, checked, and credited. If views per Short fall as volume rises, drop back to one or two slots.
- **Facts:** the AI may only use facts from the linked articles, and a second AI checks every claim against them. It can still be wrong; `shorts review` shows the sources and the check for each video.
- **Disclosure:** YouTube requires a label for realistic altered or synthetic content. Shorts with AI pictures get the label automatically; for others the call is yours: set `publish.containsSyntheticMedia` to `true` to always add it.
- **Credits:** each description lists its news sources and the Pexels videographers.

## Not built yet

- Instagram Reels and TikTok; learning from each video's views.

## Project layout

```
bin/shorts.mjs       the command-line tool
src/signals.mjs      free trend sources, ranking and cross-checking
src/safety.mjs       the deterministic topic and script filter
src/evidence.mjs     the fact pack for a story (news, full text, Wikipedia)
src/llm.mjs          the free AI chain with automatic fallback
src/writer.mjs       pick -> write -> fact-check -> rewrite (prompts in src/prompts.mjs)
src/slots.mjs        posting slots and per-slot claims
src/schedule.mjs     the Windows scheduled task
src/pipeline.mjs     the steps tied together ("slot", "run", "publish")
src/voice.mjs        narration and caption timing
src/media.mjs        stock footage and music
src/render.mjs       Remotion rendering
src/youtube.mjs      sign-in and upload
src/review.mjs       local review page
video/               the visual design (React components)
test/                run with: npm test
data/                everything the tool produces (episodes, logs, tokens); never committed
```
