import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {chromium} from 'playwright';
import {initializeMedia} from '../../server/file-bucket.mjs';
import {createApp} from '../../server/http-app.mjs';
import {selfHostedStorage} from '../../server/self-hosted-storage.mjs';
import {DataStore} from '../../server/data-store.mjs';

export async function openSite(t) {
  const root = await mkdtemp(join(tmpdir(), 'sanzo-browser-'));
  const cleanup = [];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });
  cleanup.push(() => rm(root, {recursive: true, force: true, maxRetries: 5}));
  const media = join(root, 'media');
  const env = await selfHostedStorage({DATA_DIR: join(root, 'db'), MEDIA_ROOT: media, MEDIA_STORAGE_ID: await initializeMedia(media)});
  cleanup.push(() => env.runtime.dispose());
  env.PUBLIC_REGISTRATION = 'true';
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const app = createApp(env, {origin, root: resolve('dist/client')});
  const network = {failWorkspaceWrites: false};
  server.on('request', (request, response) => {
    if (network.failWorkspaceWrites && ['PUT','PATCH'].includes(request.method) && request.url === '/api/state/workspace') {
      response.writeHead(503, {'Content-Type':'application/json'});
      response.end(JSON.stringify({error:{message:'测试工作区暂时离线。'}}));
      return;
    }
    app.emit('request', request, response);
  });
  cleanup.push(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const browser = await chromium.launch({channel: process.env.SANZO_TEST_BROWSER || undefined});
  cleanup.push(() => browser.close());
  async function openContext(options) {
    const context = await browser.newContext(options);
    await context.route(url => /^https?:$/.test(url.protocol) && url.origin !== origin, route => route.abort());
    return context;
  }
  return {env, origin, openContext, network, store: new DataStore(env.DB)};
}

export async function register(context, origin, email) {
  const response = await context.request.post(origin + '/api/auth/register', {data: {email, password: 'browser-only-password'}});
  if (response.status() !== 201) throw Error('Test registration failed: ' + response.status());
  return (await (await context.request.get(origin + '/api/auth/session')).json()).user.id;
}
