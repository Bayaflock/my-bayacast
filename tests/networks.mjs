// Stand-ins for Bluesky and Mastodon, so the tests never touch a real account.
import { createServer } from 'node:http';
export const PASS = 'abcd-efgh-ijkl-mnop', DID = 'did:plc:testtesttesttesttest';
export async function networks(port) {
  const n = { posts: new Map(), toots: [], keys: new Map(), blobs: 0, media: [], trouble: {}, calls: [], revoked: 0, tokens: new Set(['']), codes: new Map(), logins: 0, slow: 0 };
  const srv = createServer(async (q, a) => {
    const u = new URL(q.url, 'http://x'), chunks = []; for await (const c of q) chunks.push(c);
    const raw = Buffer.concat(chunks), type = q.headers['content-type'] ?? '', d = type.includes('json') && raw.length ? JSON.parse(raw) : type.includes('urlencoded') ? new URLSearchParams(raw.toString()) : null;
    const say = (s, v) => { a.writeHead(s, { 'content-type': 'application/json' }); a.end(JSON.stringify(v)); }, [, net, , ...rest] = u.pathname.split('/'), path = rest.join('/'); n.calls.push(`${net} ${path}`);
    /** One trouble at a time: a number is an answer, "lost" takes the post but breaks the line. */
    const trouble = (k) => { const t = n.trouble[k]; if (!t?.length) return null; return t.shift(); };
    if (net === 'bluesky') {
      const m = path.replace('xrpc/', '');
      if (m === 'com.atproto.server.createSession') { n.logins++; return d.password === PASS && [DID, 'bird.bsky.social'].includes(d.identifier) ? say(200, { accessJwt: 'jwt', did: DID, handle: 'bird.bsky.social' }) : say(401, { error: 'AuthenticationRequired' }); }
      if (m === 'com.atproto.identity.resolveHandle') return u.searchParams.get('handle') === 'friend.bsky.social' ? say(200, { did: 'did:plc:friend' }) : say(400, { error: 'InvalidRequest' });
      if (q.headers.authorization !== 'Bearer jwt') return say(401, {});
      if (m === 'com.atproto.repo.uploadBlob') { n.blobs++; return say(200, { blob: { $type: 'blob', ref: { $link: 'bafy' + n.blobs }, mimeType: type, size: raw.length } }); }
      if (m === 'com.atproto.repo.getRecord') return n.posts.has(u.searchParams.get('rkey')) ? say(200, {}) : say(400, { error: 'RecordNotFound' });
      if (m === 'com.atproto.repo.createRecord') {
        const t = trouble('bluesky'); if (typeof t === 'number') return say(t, { message: 'Test trouble' });
        if (n.slow) await new Promise((r) => setTimeout(r, n.slow));
        if (n.posts.has(d.rkey)) return say(400, { message: 'Record already exists' });
        n.posts.set(d.rkey, { ...d.record, at: Date.now() }); if (t === 'lost') return q.socket.destroy(); return say(200, { uri: 'at://x', cid: 'y' });
      }
    }
    if (net === 'mastodon') {
      if (path === 'api/v1/apps') return say(200, { client_id: 'cid', client_secret: 'csecret' });
      if (path === 'api/v2/instance') return say(200, { configuration: { statuses: { max_characters: 600 } } });
      if (path === 'oauth/authorize') { const c = 'code' + n.codes.size; n.codes.set(c, u.searchParams.get('code_challenge')); a.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?code=${c}&state=${u.searchParams.get('state')}` }); return a.end(); }
      if (path === 'oauth/token') { const { createHash } = await import('node:crypto'); const want = n.codes.get(d.code); n.codes.delete(d.code); return want && want === createHash('sha256').update(d.code_verifier).digest('base64url') ? say(200, { access_token: 'toot-token' }) : say(400, { error: 'invalid_grant' }); }
      if (path === 'oauth/revoke') { n.revoked++; return say(200, {}); }
      if (q.headers.authorization !== 'Bearer toot-token') return say(401, {});
      if (path === 'api/v1/accounts/verify_credentials') return say(200, { id: '77', username: 'bird' });
      if (path === 'api/v2/media') { n.media.push(raw.toString('latin1')); return say(202, { id: String(n.media.length) }); }
      if (path.startsWith('api/v1/media/')) return say(200, { id: '1' });
      if (path === 'api/v1/statuses') {
        const t = trouble('mastodon'); if (typeof t === 'number') return say(t, { error: 'Test trouble' });
        const k = q.headers['idempotency-key']; if (!n.keys.has(k)) { n.toots.push({ text: d.get('status'), media: d.getAll('media_ids[]'), at: Date.now() }); n.keys.set(k, String(n.toots.length)); }
        if (t === 'lost') return q.socket.destroy(); return say(200, { id: n.keys.get(k), url: `https://nest.example/@bird/${n.keys.get(k)}` });
      }
    }
    say(404, {});
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r)); n.stop = () => { srv.closeAllConnections(); srv.close(); }; return n;
}
