// Local review page: watch each Short and approve or reject it before anything
// is uploaded. Only reachable from this computer, and only with the one-time
// token printed when it starts.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {episodeDir, listEpisodes, loadEpisode, setStatus} from './store.mjs';

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch]);

const BADGE = {
  scripted: '#64748b',
  voiced: '#64748b',
  rendered: '#d97706',
  approved: '#059669',
  rejected: '#b91c1c',
  published: '#2563eb',
  failed: '#b91c1c',
  held: '#9333ea',
};

function card(episode) {
  const waiting = episode.status === 'rendered';
  const check = episode.factCheck;
  const hasVideo = fs.existsSync(path.join(episodeDir(episode.id), 'video.mp4'));
  const sources = (episode.research?.sources ?? []).filter((s) => /^https?:\/\//i.test(s.url)).slice(0, 12);
  const checkHtml = !check
    ? '<p class="muted">No fact-check (sample or manual episode).</p>'
    : check.pass
      ? '<p class="ok">Fact-check passed.</p>'
      : `<p class="bad">Fact-check did not pass. Read these before approving:</p><ul>${
          (check.problems.length ? check.problems : ['The checker reply could not be read.']).map((p) => `<li>${esc(p)}</li>`).join('')
        }</ul>`;
  return `
<article>
  <div class="media">${
    hasVideo
      ? `<video controls preload="metadata" src="/media/${esc(episode.id)}/video.mp4" poster="/media/${esc(episode.id)}/cover.png"></video>`
      : '<div class="novideo">Not rendered yet</div>'
  }</div>
  <div class="info">
    <span class="badge" style="background:${BADGE[episode.status] ?? '#64748b'}">${esc(episode.status)}</span>
    ${episode.demo ? '<span class="badge" style="background:#7c3aed">sample</span>' : ''}
    <h2>${esc(episode.title)}</h2>
    <p class="muted">${esc(episode.id)} · ${esc(episode.category)} · ${episode.video?.seconds ? `${episode.video.seconds.toFixed(0)}s` : ''}</p>
    ${episode.whyNow ? `<p><b>Why now:</b> ${esc(episode.whyNow)}</p>` : ''}
    ${episode.heldReason ? `<p class="bad"><b>Held, not posted:</b> ${esc(episode.heldReason)}</p>` : ''}
    ${episode.writtenBy ? `<p class="muted">Written by ${esc(episode.writtenBy)}${episode.factCheck?.checker ? `, checked by ${esc(episode.factCheck.checker)}` : ''}</p>` : ''}
    ${checkHtml}
    <details><summary>Narration</summary><ol>${episode.scenes.map((s) => `<li>${esc(s.say)}</li>`).join('')}</ol></details>
    <details><summary>Description and tags</summary><pre>${esc(episode.description)}</pre><p class="muted">${esc(episode.tags.join(', '))}</p></details>
    ${
      sources.length
        ? `<details><summary>Sources (${sources.length})</summary><ul>${sources
            .map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a></li>`)
            .join('')}</ul></details>`
        : ''
    }
    ${episode.youtube?.url ? `<p><a href="${esc(episode.youtube.url)}" target="_blank" rel="noopener noreferrer">${esc(episode.youtube.url)}</a></p>` : ''}
    ${
      waiting && !episode.demo
        ? `<div class="actions"><button class="approve" data-id="${esc(episode.id)}" data-action="approve">Approve for upload</button>
           <button class="reject" data-id="${esc(episode.id)}" data-action="reject">Reject</button></div>`
        : ''
    }
  </div>
</article>`;
}

function page() {
  const episodes = listEpisodes();
  const waiting = episodes.filter((e) => e.status === 'rendered' && !e.demo).length;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shorts review</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body{margin:0;font:16px/1.5 "Segoe UI",system-ui,sans-serif;background:#0f172a;color:#e2e8f0}
  header{padding:28px 32px 8px} h1{margin:0;font-size:26px} h2{margin:10px 0 2px;font-size:21px}
  main{padding:8px 32px 48px;display:grid;gap:22px;max-width:1100px}
  article{display:flex;gap:24px;background:#1e293b;border-radius:16px;padding:20px}
  .media{flex:0 0 250px} video,.novideo{width:250px;aspect-ratio:9/16;border-radius:12px;background:#000;display:block}
  .novideo{display:flex;align-items:center;justify-content:center;color:#64748b}
  .info{flex:1;min-width:0} .muted{color:#94a3b8;margin:2px 0} .ok{color:#34d399} .bad{color:#fca5a5}
  .badge{display:inline-block;padding:2px 12px;border-radius:99px;font-size:13px;font-weight:700;color:#fff;text-transform:uppercase;margin-right:6px}
  pre{white-space:pre-wrap;font:inherit;background:#0f172a;padding:12px;border-radius:10px}
  details{margin:8px 0} summary{cursor:pointer;color:#93c5fd} a{color:#93c5fd;word-break:break-all}
  .actions{margin-top:16px;display:flex;gap:12px}
  button{font:inherit;font-weight:700;padding:10px 22px;border:0;border-radius:10px;cursor:pointer;color:#fff}
  .approve{background:#059669} .reject{background:#475569}
  @media(max-width:720px){article{flex-direction:column}}
</style></head><body>
<header><h1>Shorts review</h1><p class="muted">${waiting} waiting for your decision · ${episodes.length} in total. Approved Shorts are uploaded by <code>shorts publish</code>.</p></header>
<main>${episodes.map(card).join('') || '<p class="muted">No episodes yet. Run <code>shorts demo</code> or <code>shorts run</code>.</p>'}</main>
<script>
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    button.disabled = true;
    const response = await fetch('/api/' + button.dataset.id + '/' + button.dataset.action, {method: 'POST', headers: {'X-Review': '1'}});
    if (response.ok) location.reload(); else { alert('That did not work: ' + (await response.text())); button.disabled = false; }
  });
</script></body></html>`;
}

function sendFile(req, res, file, type) {
  if (!fs.existsSync(file)) {
    res.writeHead(404).end('Not found');
    return;
  }
  const size = fs.statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (start > end || start >= size) {
      res.writeHead(416, {'Content-Range': `bytes */${size}`}).end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(file, {start, end}).pipe(res);
    return;
  }
  res.writeHead(200, {'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes'});
  fs.createReadStream(file).pipe(res);
}

/** Starts the review server. Returns {url, close}. */
export function startReview({port = 4780} = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  const cookie = `review=${token}`;

  const server = http.createServer((req, res) => {
    try {
      const address = server.address();
      const allowedHosts = [`127.0.0.1:${address.port}`, `localhost:${address.port}`];
      // Refuse requests addressed to any other host name (blocks DNS-rebinding tricks).
      if (!allowedHosts.includes(req.headers.host ?? '')) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const url = new URL(req.url, `http://${req.headers.host}`);

      // First visit carries the token in the link; swap it for a cookie.
      if (url.pathname === '/' && url.searchParams.get('token') === token) {
        res.writeHead(302, {'Set-Cookie': `${cookie}; HttpOnly; SameSite=Strict; Path=/`, Location: '/'}).end();
        return;
      }
      const signedIn = (req.headers.cookie ?? '').split(/;\s*/).includes(cookie);
      if (!signedIn) {
        res.writeHead(401, {'Content-Type': 'text/plain'}).end('Open the link printed by "shorts review".');
        return;
      }

      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}).end(page());
        return;
      }

      const media = /^\/media\/([a-z0-9-]+)\/(video\.mp4|cover\.png)$/.exec(url.pathname);
      if (req.method === 'GET' && media) {
        sendFile(req, res, path.join(episodeDir(media[1]), media[2]), media[2].endsWith('.mp4') ? 'video/mp4' : 'image/png');
        return;
      }

      const action = /^\/api\/([a-z0-9-]+)\/(approve|reject)$/.exec(url.pathname);
      if (req.method === 'POST' && action) {
        // The custom header and same-origin check stop other websites from pressing the buttons.
        const origin = req.headers.origin;
        const sameOrigin = !origin || allowedHosts.some((host) => origin === `http://${host}`);
        if (!sameOrigin || req.headers['x-review'] !== '1') {
          res.writeHead(403).end('Forbidden');
          return;
        }
        const episode = loadEpisode(action[1]);
        if (episode.status !== 'rendered' || episode.demo) {
          res.writeHead(409).end(`Episode is "${episode.status}", not waiting for review.`);
          return;
        }
        setStatus(episode.id, action[2] === 'approve' ? 'approved' : 'rejected', {reviewedAt: new Date().toISOString()});
        res.writeHead(200).end('ok');
        return;
      }

      res.writeHead(404).end('Not found');
    } catch (error) {
      res.writeHead(500, {'Content-Type': 'text/plain'}).end(error.message);
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({url: `http://127.0.0.1:${server.address().port}/?token=${token}`, close: () => server.close()});
    });
  });
}
