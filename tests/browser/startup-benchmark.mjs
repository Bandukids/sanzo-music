import test from 'node:test';
import assert from 'node:assert/strict';
import {openSite} from './site.mjs';

test('cold mobile visits to home and create', {timeout:180000}, async t => {
  const {origin, openContext} = await openSite(t);
  for (const path of ['/', '/create/']) {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const context = await openContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
        deviceScaleFactor:2,reducedMotion:'reduce'});
      const page = await context.newPage();
      const failures = [];
      page.on('pageerror', e => failures.push(e.message));
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', {rate:4});
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', {
        offline:false, latency:80, downloadThroughput:250000, uploadThroughput:125000
      });
      await page.goto(origin + path);
      await page.locator('[data-account-entry]').waitFor({state:'attached'});
      if (path === '/create/') await page.locator('#draft-list .draft-card').first().waitFor();
      await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0);
      const stats = await page.evaluate(() => {
        const files = performance.getEntriesByType('resource').filter(r =>
          r.name.startsWith(location.origin + '/') && /\.(css|js)$/.test(new URL(r.name).pathname));
        return {
          fcpMs:Math.round(performance.getEntriesByName('first-contentful-paint')[0].startTime),
          domMs:Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd),
          requests:files.length, bytes:files.reduce((n,r) => n + r.encodedBodySize, 0),
          uncompressed:files.reduce((n,r) => n + r.decodedBodySize, 0)
        };
      });
      const css = await page.locator('link[data-account-styles]').getAttribute('href');
      const response = await context.request.head(origin + css);
      assert.ok(response.ok());
      assert.match(response.headers()['cache-control'],/immutable/);
      assert.deepEqual(failures, []);
      assert.ok(stats.requests > 0 && stats.requests <= (path === '/' ? 2 : 6), 'Unexpected script or stylesheet count');
      assert.ok(stats.bytes > 0 && stats.bytes < stats.uncompressed / 2, 'Startup assets should be compressed');
      samples.push(stats);
      await context.close();
    }
    const medians = Object.fromEntries(Object.keys(samples[0]).map(k => [k,samples.map(s => s[k]).sort((a,b) => a-b)[1]]));
    console.log(JSON.stringify({path,...medians}));
  }
});
