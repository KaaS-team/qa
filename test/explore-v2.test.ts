// explore v2: parallel scouts, a verifier, and a re-crawl that marks stale nodes.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { explore, readStale, recrawl, scoutCrawl, type PageFetcher } from '../src/explore/index.ts';
import { startApp } from './fixtures/explore-app/server.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'kaas-explore2-'));
const ids = (r: { routes: Array<{ id: string }> }) => r.routes.map((x) => x.id).sort();

test('three scouts find the same routes as one crawl, in a stable order', async () => {
  const { server, url } = await startApp();
  try {
    const one = await scoutCrawl(url, { budget: 25 });
    const many = await scoutCrawl(url, { budget: 25, scouts: 3 });
    const again = await scoutCrawl(url, { budget: 25, scouts: 3 });
    assert.deepEqual(ids(many), ids(one));
    assert.deepEqual(many, again);
    const known = new Set(ids(many));
    assert.ok(many.edges.every((e) => known.has(e.from) && known.has(e.to)));
    assert.ok(many.edges.some((e) => e.from === 'home' && e.to === 'about'));
  } finally {
    server.close();
  }
});

test('scouts really run side by side', async () => {
  const { server, url } = await startApp();
  try {
    let live = 0;
    let peak = 0;
    const fetcher: PageFetcher = async (u) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 15));
      try {
        const res = await fetch(u, { redirect: 'manual' });
        return { status: res.status, html: res.status < 300 ? await res.text() : '', ...(res.headers.get('location') ? { redirectedTo: res.headers.get('location')! } : {}) };
      } finally {
        live--;
      }
    };
    await scoutCrawl(url, { budget: 25, scouts: 3, fetcher });
    assert.ok(peak > 1, `peak concurrency was ${peak}`);
  } finally {
    server.close();
  }
});

test('the scout budget still holds', async () => {
  const { server, url } = await startApp();
  try {
    const r = await scoutCrawl(url, { budget: 3, scouts: 3 });
    assert.ok(r.routes.length <= 3);
    assert.equal(r.truncated, true);
  } finally {
    server.close();
  }
});

test('the verifier drops a route that no longer answers', async () => {
  const { server, url } = await startApp();
  try {
    // The first fetch of /about works; the verifier then sees it gone.
    const hits = new Map<string, number>();
    const fetcher: PageFetcher = async (u) => {
      const n = (hits.get(u.pathname) ?? 0) + 1;
      hits.set(u.pathname, n);
      if (u.pathname === '/about' && n > 1) return { status: 404, html: '' };
      const res = await fetch(u, { redirect: 'manual' });
      return { status: res.status, html: res.status < 300 ? await res.text() : '', ...(res.headers.get('location') ? { redirectedTo: res.headers.get('location')! } : {}) };
    };
    const unverified = await scoutCrawl(url, { budget: 25, scouts: 2, fetcher });
    hits.clear();
    const verified = await scoutCrawl(url, { budget: 25, scouts: 2, fetcher, verify: true });
    assert.ok(ids(unverified).includes('about'));
    assert.ok(!ids(verified).includes('about'));
    assert.ok(verified.edges.every((e) => e.from !== 'about' && e.to !== 'about'));
  } finally {
    server.close();
  }
});

test('re-crawl marks a vanished route stale, keeps it, revives it, and removes it after three misses', async () => {
  const { server, url } = await startApp();
  try {
    const cwd = tmp();
    let gone = false;
    const fetcher: PageFetcher = async (u) => {
      if (gone && u.pathname === '/about') return { status: 404, html: '' };
      const res = await fetch(u, { redirect: 'manual' });
      return { status: res.status, html: res.status < 300 ? await res.text() : '', ...(res.headers.get('location') ? { redirectedTo: res.headers.get('location')! } : {}) };
    };
    const night = (d: number) => ({ url, cwd, fetcher, now: () => new Date(Date.UTC(2026, 11, d)) });

    await explore({ url, cwd, fetcher });
    gone = true;
    const n1 = await recrawl(night(1));
    assert.deepEqual(n1.stale.map((s) => [s.id, s.misses]), [['about', 1]]);
    assert.ok(n1.knowledge.routes.some((r) => r.id === 'about'), 'still in the graph');
    assert.deepEqual(readStale(cwd).map((s) => s.id), ['about']);

    const n2 = await recrawl(night(2));
    assert.equal(n2.stale[0]?.misses, 2);
    assert.equal(n2.stale[0]?.since, new Date(Date.UTC(2026, 11, 1)).toISOString(), 'since stays the first miss');

    gone = false;
    const back = await recrawl(night(3));
    assert.deepEqual(back.revived, ['about']);
    assert.deepEqual(readStale(cwd), []);

    gone = true;
    await recrawl(night(4));
    await recrawl(night(5));
    const last = await recrawl(night(6));
    assert.deepEqual(last.removed, ['about']);
    assert.ok(!last.knowledge.routes.some((r) => r.id === 'about'));
    assert.deepEqual(readStale(cwd), []);
  } finally {
    server.close();
  }
});

test('a truncated re-crawl marks nothing stale', async () => {
  const { server, url } = await startApp();
  try {
    const cwd = tmp();
    await explore({ url, cwd });
    const r = await recrawl({ url, cwd, budget: 2, scouts: 1 });
    assert.equal(r.truncated, true);
    assert.deepEqual(r.stale, []);
  } finally {
    server.close();
  }
});
