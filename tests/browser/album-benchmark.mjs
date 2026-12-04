import test from 'node:test';
import assert from 'node:assert/strict';
import {openSite, register} from './site.mjs';

test('album interactions under mobile CPU throttling', {timeout: 240000}, async t => {
  const {openContext, origin, store} = await openSite(t);
  for (const size of [100, 1000]) {
    const context = await openContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2});
    const id = await register(context, origin, size + '@example.test');
    const drafts = Array.from({length: size}, (_, i) => ({id: 'song-' + i, title: 'Song ' + i, type: 'songs', workspace: 'default', kind: 'demo'}));
    await store.save(id, 'workspace', {drafts, albums: [{id: 'large', title: 'Large album', tracks: drafts.map(s => s.id)}]}, 0);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', {rate: 4});
    await page.goto(origin + '/create/#library');
    await page.locator('[data-open-album="large"]').waitFor();
    const sample = (selector, action, value) => page.locator(selector).first().evaluate(async (element, {action, value}) => {
      await new Promise(requestAnimationFrame);
      const start = performance.now();
      if (action === 'input') {
        element.value = value;
        element.dispatchEvent(new Event('input', {bubbles: true}));
      } else element.click();
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      return {ms: Math.round(performance.now() - start), nodes: document.querySelector('#library-content').querySelectorAll('*').length};
    }, {action, value});
    const times = [];
    for (let trial = 0; trial < 3; trial++) {
      const open = await sample('[data-open-album="large"]');
      await sample('[data-edit-album="large"]');
      const reorder = await sample('[data-move-song][data-direction="1"]:enabled');
      const search = await sample('#album-search', 'input', 'Song ' + (size - 1));
      assert.equal(await page.locator('[data-choose-song="song-' + (size - 1) + '"]').count(), 1);
      times.push({open, reorder, search});
      await sample('[data-cancel-album]');
      await sample('[data-albums-back]');
    }
    const summary = Object.fromEntries(Object.keys(times[0]).map(key => {
      const samples = times.map(time => time[key]).filter(Boolean).sort((a,b) => a.ms - b.ms);
      return [key, samples[1] || null];
    }));
    console.log(JSON.stringify({size, cpuThrottle: 4, medianOf: 3, ...summary}));
    assert.ok(summary.open.nodes < 600 && summary.reorder.nodes < 450);
    await page.locator('[data-open-album="large"]').click();
    await page.locator('[data-edit-album="large"]').click();
    const boundary = page.locator('[data-move-song="song-24"][data-direction="1"]');
    await boundary.focus();
    await boundary.press('Enter');
    assert.equal(await boundary.evaluate(button => button === document.activeElement), true);
    assert.match(await page.locator('#selected-album-songs .selected-song').first().textContent(), /26Song 24/);
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/state/workspace') && r.request().method() === 'PUT' && r.ok()), page.locator('#album-form [type="submit"]').click()]);
    const ordered = (await store.document(id, 'workspace')).data.albums[0].tracks;
    assert.equal(ordered.length, size);
    assert.deepEqual(ordered.slice(24,26), ['song-25','song-24']);
    await context.close();
  }
});
