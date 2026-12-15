import test from 'node:test';
import assert from 'node:assert/strict';
import {openSite, register} from './site.mjs';

function median(samples) {
  const sorted = [...samples].sort((a,b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(2));
}

test('large workspaces keep filtering and typing responsive', {timeout: 240000}, async t => {
  const {openContext, origin, store} = await openSite(t);
  for (const size of [100, 1000]) {
    const context = await openContext({viewport:{width:390,height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:2});
    const owner = await register(context, origin, 'drafts-' + size + '@example.test');
    const lyrics = 'A quiet street, a light left on, the last train home.\n'.repeat(6);
    const drafts = Array.from({length:size}, (_, i) => ({
      id:'track-' + i, type:'songs', kind:'demo', title:'Track ' + i, workspace:'default',
      description:'Piano and rain', lyrics, form:{mode:'custom', lyrics, workspace:'default'}
    }));
    await store.save(owner, 'workspace', {drafts, liked:['blue'], albums:[{id:'a',title:'Favorites',tracks:['track-0']}]}, 0);
    const page = await context.newPage();
    const writes = [];
    page.on('request', request => {
      if (request.url() === origin + '/api/state/workspace' && request.method() !== 'GET') {
        writes.push({method:request.method(), bytes:request.postDataBuffer().length});
      }
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', {rate:4});
    await page.goto(origin + '/create/');
    await page.locator('#draft-list .draft-card').first().waitFor();
    const results = await page.evaluate(async () => {
      const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const scope = value => document.querySelector('[data-draft-scope="' + value + '"]');
      const list = document.querySelector('#draft-list');
      const nodes = list.querySelectorAll('*').length;
      const filter = [], filterWork = [], typing = [];
      for (let i = 0; i < 5; i++) {
        scope('abc').click();
        await frames();
        if (list.children.length) throw Error('Empty filter still contains drafts');
        const start = performance.now();
        scope('all').click();
        filterWork.push(performance.now() - start);
        await frames();
        filter.push(performance.now() - start);
        if (list.firstElementChild?.dataset.creationId !== 'track-0') throw Error('Draft order changed');
        if (getComputedStyle(list.firstElementChild).opacity !== '1') throw Error('Draft is still fading in');
      }
      const input = document.querySelector('#song-description');
      const saved = new Promise(resolve => {
        function handleSync({detail}) {
          if (detail.namespace !== 'workspace' || detail.status !== 'saved') return;
          window.removeEventListener('sanzo-sync', handleSync);
          resolve();
        }
        window.addEventListener('sanzo-sync', handleSync);
      });
      input.focus();
      for (const char of 'A new line of lyrics') {
        input.value += char;
        const start = performance.now();
        input.dispatchEvent(new InputEvent('input', {bubbles:true, data:char, inputType:'insertText'}));
        typing.push(performance.now() - start);
        await new Promise(requestAnimationFrame);
      }
      await saved;
      return {filter, filterWork, typing, nodes, cards:list.children.length, value:input.value};
    });
    const workspace = origin + '/api/state/workspace';
    const fullBytes = (await (await context.request.get(workspace)).body()).length;
    const [refresh] = await Promise.all([
      page.waitForResponse(r => r.url() === workspace && r.request().method() === 'GET'),
      page.evaluate(() => { document.activeElement.blur(); window.dispatchEvent(new Event('focus')); })
    ]);
    const refreshBytes = (await refresh.body()).length;
    assert.equal((await refresh.json()).unchanged,true);
    assert.ok(refreshBytes < 128);
    console.log(JSON.stringify({size, writes, fullBytes, refreshBytes, cpuThrottle:4, cards:results.cards, nodes:results.nodes,
      filterMs:median(results.filter), filterHandlerMs:median(results.filterWork), inputHandlerMs:median(results.typing)}));
    assert.equal(results.cards,25);
    assert.equal(writes.length,1);
    assert.equal(writes[0].method,'PATCH');
    assert.ok(writes[0].bytes < 4096, 'A short edit should not upload the collection');
    assert.ok(results.nodes < 1000);
    const saved = (await store.document(owner, 'workspace')).data;
    assert.equal(saved.form.description,results.value);
    assert.equal(saved.drafts.length, size);
    assert.equal(saved.drafts.at(-1).lyrics, lyrics);
    assert.deepEqual(saved.liked, ['blue']);
    assert.deepEqual(saved.albums[0].tracks, ['track-0']);
    await page.locator('#draft-search').fill('Track ' + (size - 1));
    assert.equal(await page.locator('#draft-list .draft-card').count(),1);
    assert.equal(await page.locator('#draft-list .draft-card').getAttribute('data-creation-id'),'track-' + (size - 1));
    const fits = await page.locator('#draft-search').evaluate(field => field.getBoundingClientRect().right <= innerWidth);
    assert.equal(fits,true);
    await context.close();
  }
});
