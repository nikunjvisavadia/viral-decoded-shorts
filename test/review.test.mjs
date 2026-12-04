import assert from 'node:assert/strict';
import http from 'node:http';
import {test} from 'node:test';
import {startReview} from '../src/review.mjs';

/** Plain http request so the Host header can be set freely (fetch does not allow that). */
function request(url, {method = 'GET', headers = {}} = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {method, headers}, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body}));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the review page is locked to this computer and to the token', async () => {
  const server = await startReview({port: 0});
  try {
    const url = new URL(server.url);
    const base = url.origin;

    // No token, no cookie.
    assert.equal((await request(`${base}/`)).status, 401);
    assert.equal((await request(`${base}/?token=wrong`)).status, 401);

    // Another host name pointing at this server (DNS rebinding) is refused outright.
    assert.equal((await request(`${base}/`, {headers: {Host: 'evil.example'}})).status, 403);

    // The real link sets a cookie and redirects to a clean address.
    const first = await request(server.url);
    assert.equal(first.status, 302);
    const cookie = first.headers['set-cookie'][0].split(';')[0];
    assert.match(first.headers['set-cookie'][0], /HttpOnly/);
    assert.match(first.headers['set-cookie'][0], /SameSite=Strict/);

    const page = await request(`${base}/`, {headers: {Cookie: cookie}});
    assert.equal(page.status, 200);
    assert.match(page.body, /Shorts review/);

    // Approve/reject need the custom header and a same-origin request, even with the cookie.
    const noHeader = await request(`${base}/api/demo/approve`, {method: 'POST', headers: {Cookie: cookie}});
    assert.equal(noHeader.status, 403);
    const crossSite = await request(`${base}/api/demo/approve`, {
      method: 'POST',
      headers: {Cookie: cookie, 'X-Review': '1', Origin: 'https://evil.example'},
    });
    assert.equal(crossSite.status, 403);
    const noCookie = await request(`${base}/api/demo/approve`, {method: 'POST', headers: {'X-Review': '1'}});
    assert.equal(noCookie.status, 401);

    // Paths outside the two allowed media files are not served.
    assert.equal((await request(`${base}/media/demo/episode.json`, {headers: {Cookie: cookie}})).status, 404);
    assert.equal((await request(`${base}/media/..%2F..%2F.env/video.mp4`, {headers: {Cookie: cookie}})).status, 404);
  } finally {
    server.close();
  }
});
