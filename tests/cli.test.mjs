import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, stat, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {PassThrough, Readable, Writable} from 'node:stream';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {run} from '../cli/lib/main.mjs';
import {Client, waitFor} from '../cli/lib/client.mjs';
import {SITE_ORIGIN, configPath, writeConfig} from '../cli/lib/config.mjs';
import {createCommands} from '../cli/lib/commands.mjs';
import {saveFile} from '../cli/lib/io.mjs';
import {initializeMedia} from '../server/file-bucket.mjs';
import {selfHostedStorage} from '../server/self-hosted-storage.mjs';
import {createApp} from '../server/http-app.mjs';
import {createInvite} from '../server/auth.mjs';
import {musicInput} from '../server/generations.mjs';

const execute = promisify(execFile);
const jobId = '11111111-1111-4111-8111-111111111111';
const analysisId = '22222222-2222-4222-8222-222222222222';
const cookieValue = 'sanzo_session=' + 'a'.repeat(43);
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json', ...headers}});

async function temporary(t, {cleanup = true} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'sanzo-cli-'));
  if (cleanup) t.after(() => rm(root, {recursive: true, force: true}));
  return root;
}

async function invoke(root, args, {input = '', env = {}, ...options} = {}) {
  let out = '', err = '';
  const code = await run(['--json', ...args], {
    env: {XDG_CONFIG_HOME: root, ...env}, stdin: Readable.from([input]), stdout: {write: s => { out += s; }}, stderr: {write: s => { err += s; }}, ...options
  });
  return {code, out, err, data: out && !args.includes('--help') ? JSON.parse(out) : undefined, error: code ? JSON.parse(err).error : undefined};
}

test('standalone executable, command discovery and parameter errors', async t => {
  const root = await temporary(t);
  const result = await execute(process.execPath, ['cli/bin/sanzo.mjs', '--help'], {cwd: resolve('.')});
  assert.match(result.stdout, /songs create/);
  assert.match(result.stdout, /https:\/\/sanzomusic\.com/);
  assert.doesNotMatch(result.stdout, /--url|--config|config set-url|127\.0\.0\.1/);
  for (const command of createCommands()) {
    const help = await invoke(root, [...command.path.split(' '), '--help']);
    assert.equal(help.code, 0, command.path); assert.match(help.out, /选项/);
  }
  for (const args of [['wat'], ['assets','download'], ['health','extra'], ['songs','create','--emtion','bad'], ['health','--lyrics','text'], ['api','DELETE','/api/assets/id'], ['config','set-url','https://other.test'], ['config','show'], ['--url','https://other.test','account','show'], ['--config','other.json','health']]) {
    const result = await invoke(root, args, {fetchImpl: () => { throw Error('must not fetch'); }});
    assert.equal(result.code, 2, args.join(' ')); assert.equal(result.out, '');
  }
});

test('fixed website needs no configuration, ignores legacy URLs and only reuses its own session', async t => {
  const root = await temporary(t), path = configPath({XDG_CONFIG_HOME: root});
  const requests = [];
  const fetchImpl = async (url, init) => { requests.push({url: String(url), cookie: init.headers.get('Cookie')}); return json({ok: true}); };
  assert.equal((await invoke(root, ['account','show'], {fetchImpl})).code, 0);
  assert.equal(requests[0].url, SITE_ORIGIN + '/api/account'); assert.equal(requests[0].cookie, null);
  await mkdir(join(root, 'sanzo'), {recursive: true});
  await writeFile(path, JSON.stringify({url: 'http://127.0.0.1:4173', sessions: {[SITE_ORIGIN]: {cookie: cookieValue}, 'https://other.test': {cookie: 'wrong=site'}}}));
  assert.equal((await invoke(root, ['account','show'], {env: {SANZO_URL: 'https://other.test', SANZO_CONFIG: '/not-used.json'}, fetchImpl})).code, 0);
  assert.equal(requests[1].url, SITE_ORIGIN + '/api/account'); assert.equal(requests[1].cookie, cookieValue);
  await writeConfig(path, {cookie: cookieValue, url: 'https://other.test', sessions: {'https://other.test': {cookie: 'wrong=site'}}});
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {cookie: cookieValue});
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
  await writeFile(path, JSON.stringify({url: 'https://other.test', sessions: {'https://other.test': {cookie: 'wrong=site'}}}));
  assert.equal((await invoke(root, ['account','show'], {fetchImpl})).code, 0);
  assert.equal(requests.at(-1).cookie, null);
  await writeFile(path, '{broken');
  assert.equal((await invoke(root, ['account','show'])).error.code, 'SESSION');
  const login = await invoke(root, ['auth','login','--email','person@example.test','--password-stdin'], {input: 'test password', fetchImpl: async () => json({ok: true}, 200, {'Set-Cookie': cookieValue + '; Path=/; HttpOnly'})});
  assert.equal(login.code, 0); assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {cookie: cookieValue});
});

test('sanzo login prompts for email and a hidden password without flags', async t => {
  const root = await temporary(t);
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdin.isRaw = false;
  stdin.setRawMode = mode => { stdin.isRaw = mode; };
  const password = 'interactive-test-password';
  let transcript = '';
  const stderr = new Writable({write(chunk, encoding, done) {
    const prompt = chunk.toString();
    transcript += prompt;
    if (prompt.includes('账号邮箱')) setImmediate(() => stdin.write('player@example.test\n'));
    if (prompt.includes('密码：')) setImmediate(() => stdin.write(password + '\r'));
    done();
  }});
  const code = await run(['login'], {env: {XDG_CONFIG_HOME: root}, stdin, stderr, stdout: {write(){}},
    fetchImpl: async (url, init) => {
      assert.deepEqual(JSON.parse(init.body), {email: 'player@example.test', password});
      return json({ok: true}, 200, {'Set-Cookie': cookieValue + '; HttpOnly'});
    }});
  assert.equal(code, 0);
  assert.equal(stdin.isRaw, false);
  assert.ok(!transcript.includes(password));
  assert.deepEqual(JSON.parse(await readFile(configPath({XDG_CONFIG_HOME: root}), 'utf8')), {cookie: cookieValue});
});

test('login stores only returned session; password stdin preserves spaces and is not echoed', async t => {
  const root = await temporary(t), password = '  password with spaces  ';
  let seen;
  const result = await invoke(root, ['auth','login','--email','person@example.test','--password-stdin'], {input: password + '\n', fetchImpl: async (url, init) => {
    seen = JSON.parse(init.body); assert.equal(init.headers.get('Origin'), SITE_ORIGIN);
    assert.equal(new URL(url).origin, SITE_ORIGIN);
    return json({ok: true}, 200, {'Set-Cookie': cookieValue + '; Path=/; HttpOnly; SameSite=Strict'});
  }});
  assert.equal(result.code, 0); assert.equal(seen.password, password);
  assert.ok(!result.out.includes(password)); assert.ok(!result.err.includes(password));
  const config = await readFile(configPath({XDG_CONFIG_HOME: root}), 'utf8');
  assert.ok(!config.includes(password)); assert.ok(config.includes(cookieValue));
});

test('Cookie import verifies account first, rejects header injection and does not save invalid sessions', async t => {
  const root = await temporary(t);
  const failed = await invoke(root, ['auth','import-cookie','--cookie-stdin'], {input: cookieValue, fetchImpl: async () => json({error: {message: '登录失效。'}}, 401)});
  assert.equal(failed.code, 3);
  await assert.rejects(readFile(configPath({XDG_CONFIG_HOME: root})), {code: 'ENOENT'});
  const injection = await invoke(root, ['auth','import-cookie','--cookie-stdin'], {input: 'a=b\r\nHost: evil.test', fetchImpl: () => { throw Error('must not fetch'); }});
  assert.equal(injection.code, 2);
  const ok = await invoke(root, ['auth','import-cookie','--cookie-stdin'], {input: cookieValue + '\n', fetchImpl: async (url, init) => {
    assert.equal(new URL(url).origin, SITE_ORIGIN); assert.equal(init.headers.get('Cookie'), cookieValue); return json({profile: {name: 'Tester'}});
  }});
  assert.equal(ok.code, 0); assert.ok(!ok.out.includes(cookieValue));
});

test('transport rejects foreign origins, redirects and path escapes without forwarding cookies', async () => {
  let calls = 0;
  const client = new Client({url: 'https://sanzo.test', cookie: cookieValue, fetchImpl: async (url, init) => {
    calls++; assert.equal(new URL(url).origin, SITE_ORIGIN); assert.equal(init.redirect, 'manual'); return new Response(null, {status: 302, headers: {Location: 'https://foreign.test'}});
  }});
  for (const path of ['https://evil.test/api/x','//evil.test/api/x','/api/../../outside','/api/..\\outside']) await assert.rejects(client.request(path), /只允许/);
  assert.equal(calls, 0);
  await assert.rejects(client.request('/api/account'), error => error.code === 'REDIRECT' && error.exitCode === 3);
  assert.equal(calls, 1);
});

test('generation commands map to the same validated server inputs as the website', async t => {
  const root = await temporary(t), lyrics = join(root, '歌词.txt'); await writeFile(lyrics, '[Verse]\n窗外的雨');
  const seen = [];
  const fetchImpl = async (url, init) => {
    const payload = JSON.parse(init.body); assert.match(payload.requestKey, /^[\w-]{16,100}$/);
    const normalized = musicInput(payload); seen.push(normalized);
    return json({job: {id: jobId, status: 'queued', input: normalized}});
  };
  const cases = [
    ['songs','create','--styles','piano pop','--lyrics','@' + lyrics,'--bpm','85','--keyscale','C major','--time-signature','4'],
    ['songs','create','--model','minimax-music','--styles','ambient piano','--instrumental'],
    ['songs','create','--model','yue2','--styles','folk','--lyrics','hello'],
    ['abc','create','--styles','piano','--instrumental'],
    ['speech','design','--text','你好','--voice','deep','--title','欢迎'],
    ['speech','clone','--model','qwen-tts','--text','你好','--voice','preset:warm'],
    ['speech','clone','--model','index-tts','--text','你好','--voice','voice-test','--emotion','[0.5,0,0,0,0,0,0,0.1]'],
    ['studio','analyze','--source','source-test'],
    ['studio','cover','--source','source-test','--analysis',analysisId,'--lyrics','新的歌词','--styles','jazz'],
    ['studio','convert','--kind','song','--source','source-test','--voice','preset:clear'],
    ['studio','convert','--kind','speech','--source','source-test','--voice','my-voice']
  ];
  for (const args of cases) assert.equal((await invoke(root, args, {fetchImpl})).code, 0, args.join(' '));
  assert.equal(seen[0].requestedBpm, 85); assert.equal(seen[0].lyrics, '[Verse]\n窗外的雨');
  assert.deepEqual(seen.map(i => i.model), ['ace-step','minimax-music','yue2','yue2-abc','qwen-voice-design','qwen-voice-clone','index-voice-clone','cover-inference','yue2-cover','seedvc-song','seedvc-speech']);
  for (const args of [
    ['songs','create','--styles','pop'], ['songs','create','--styles','pop','--instrumental','--bpm','2'],
    ['speech','clone','--text','你好','--voice','preset:warm','--emotion','[0,0,0,0,0,0,0,0]'],
    ['speech','clone','--model','index-tts','--text','你好','--voice','preset:warm','--emotion','[2]'],
    ['songs','create','--styles','pop','--instrumental','--interval','0']
  ]) assert.equal((await invoke(root, args, {fetchImpl: () => { throw Error('must not fetch'); }})).code, 2);
});

test('assistant actions, payload files and generic API preserve JSON and newlines', async t => {
  const root = await temporary(t), file = join(root, 'data.json');
  await writeFile(file, JSON.stringify({action: 'lyrics', kind: 'songs', text: 'one\ntwo'}));
  const bodies = [];
  const fetchImpl = async (url, init) => { bodies.push(JSON.parse(init.body)); return json({result: {text: 'ok'}}); };
  assert.equal((await invoke(root, ['api','POST','/api/assistant','--data','@' + file], {fetchImpl})).code, 0);
  assert.equal((await invoke(root, ['assistant','translate','--text','-','--context','{"language":"en"}'], {input: '你好\n世界', fetchImpl})).code, 0);
  assert.equal((await invoke(root, ['assistant','emotion','--text','开心'], {fetchImpl})).code, 0);
  assert.equal(bodies[0].text, 'one\ntwo'); assert.equal(bodies[1].text, '你好\n世界');
  assert.equal(bodies[1].target, 'lyrics'); assert.equal(bodies[2].target, 'emotion-description');
  const bytes = Buffer.from('你好世界');
  const splitInput = Readable.from([bytes.subarray(0,1), bytes.subarray(1,5), bytes.subarray(5)]);
  const unicode = await invoke(root, ['assistant','polish','--text','-'], {stdin: splitInput, fetchImpl});
  assert.equal(unicode.code, 0); assert.equal(bodies.at(-1).text, '你好世界');
});

test('ambiguous submissions return their request key and never retry automatically', async t => {
  const root = await temporary(t); let calls = 0;
  const result = await invoke(root, ['songs','create','--styles','piano','--instrumental','--request-key','stable-request-key-0001'], {fetchImpl: async () => { calls++; throw Error('Secret stack or token'); }});
  assert.equal(calls, 1); assert.equal(result.code, 1);
  assert.equal(result.error.details.requestKey, 'stable-request-key-0001'); assert.ok(!result.err.includes('Secret stack'));
  const failed = await invoke(root, ['songs','create','--styles','piano','--instrumental'], {fetchImpl: async () => json({job: {id: jobId, status: 'unknown', error: '请核对上游任务。'}})});
  assert.equal(failed.code, 5); assert.ok(failed.error.details.requestKey);
});

test('wait handles queued/running/succeeded, failures, fallback, deadline and cancellation', async () => {
  let calls = 0;
  const client = new Client({url: 'https://sanzo.test', fetchImpl: async () => json({job: {id: jobId, status: ['queued','running','succeeded'][calls++]}})});
  const progress = [];
  assert.equal((await waitFor(client, jobId, {sleep: async () => {}, progress: s => progress.push(s)})).job.status, 'succeeded');
  assert.equal(progress.length, 3); assert.equal(calls, 3);
  for (const status of ['failed','unknown']) {
    const failing = new Client({url: 'https://sanzo.test', fetchImpl: async () => json({job: {status, error: '任务失败'}})});
    await assert.rejects(waitFor(failing, jobId), error => error.exitCode === 5 && error.details.job.status === status);
  }
  const fallback = new Client({url: 'https://sanzo.test', fetchImpl: async () => json({cover: {status: 'fallback', art: 'covers/lofi.webp'}})});
  assert.equal((await waitFor(fallback, jobId, {cover: true})).cover.status, 'fallback');
  const pending = new Client({url: 'https://sanzo.test', fetchImpl: async () => json({job: {status: 'queued'}})});
  await assert.rejects(waitFor(pending, jobId, {waitTimeout: 1}), error => error.code === 'WAIT_TIMEOUT');
  const controller = new AbortController(); controller.abort();
  const cancelled = new Client({url: 'https://sanzo.test', signal: controller.signal, fetchImpl: async () => { throw Error('abort'); }});
  await assert.rejects(cancelled.request('/api/account'), error => error.exitCode === 130);
});

test('state saves require revision, expose conflicts and never overwrite automatically', async t => {
  const root = await temporary(t); let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    if (init.method === 'GET') return json({revision: 3, data: {workspaces: []}});
    assert.equal(JSON.parse(init.body).revision, 3);
    return json({error: {code: 'CONFLICT', message: '另一页面已更新。'}, current: {revision: 4, data: {workspaces: [{id: 'other'}]}}}, 409);
  };
  const result = await invoke(root, ['workspaces','create','我的作品'], {fetchImpl});
  assert.equal(result.code, 4); assert.equal(result.error.details.current.revision, 4); assert.equal(calls, 2);
  assert.equal((await invoke(root, ['state','put','workspace','--data','{}'], {fetchImpl})).code, 2);
});

test('atomic downloads stream data, reject overwrite and clean partial files on failure', async t => {
  const root = await temporary(t), output = join(root, 'audio.mp3');
  const bytes = Buffer.from([73,68,51,0,1,2,3]);
  const client = new Client({url: 'https://sanzo.test', fetchImpl: async () => new Response(bytes)});
  await client.download('/api/assets/test', output);
  assert.deepEqual(await readFile(output), bytes);
  await assert.rejects(client.download('/api/assets/test', output), error => error.code === 'FILE_EXISTS');
  await saveFile(output, 'replacement', {force: true}); assert.equal(await readFile(output, 'utf8'), 'replacement');
  const broken = new ReadableStream({start(controller) { controller.enqueue(bytes); controller.error(Error('interrupted')); }});
  await assert.rejects(saveFile(join(root, 'broken.mp3'), broken));
  await assert.rejects(stat(join(root, 'broken.mp3')), {code: 'ENOENT'});
  const {readdir} = await import('node:fs/promises'); assert.ok(!(await readdir(root)).some(f => f.endsWith('.part')));
});

test('fallback cover downloads allow only known same-origin static assets', async t => {
  const root = await temporary(t), output = join(root, 'cover.webp');
  const calls = [];
  const result = await invoke(root, ['covers','download','song',jobId,'--output',output], {fetchImpl: async url => {
    calls.push(String(url));
    return new URL(url).pathname === '/api/covers' ? json({covers: [{targetType: 'song', targetId: jobId, art: 'covers/lofi.webp'}]}) : new Response('webp');
  }});
  assert.equal(result.code, 0); assert.equal(await readFile(output, 'utf8'), 'webp'); assert.match(calls[1], /\/covers\/lofi.webp$/);
  const client = new Client({url: 'https://sanzo.test'});
  await assert.rejects(client.request('/.env', {staticAsset: true}), /只允许/);
});

test('real HTTP server: invitation, login, quota, uploads, state, speech job, albums, covers, releases, trash and admin', async t => {
  const root = await temporary(t, {cleanup: false}), media = join(root, 'media');
  let app, env;
  t.after(async () => {
    if (app?.listening) { app.closeAllConnections(); await new Promise(resolveClose => app.close(resolveClose)); }
    await env?.runtime.dispose();
    // Windows requires closing SQLite before removing its directory.
    await rm(root, {recursive: true, force: true});
  });
  const marker = await initializeMedia(media);
  env = await selfHostedStorage({DATA_DIR: join(root, 'db'), MEDIA_ROOT: media, MEDIA_STORAGE_ID: marker});
  env.RUNNINGHUB_CN_API_KEY = 'test-only-not-a-real-api-key';
  let upstreamSubmissions = 0;
  app = createServer();
  app.listen(0, '127.0.0.1'); await once(app, 'listening');
  const url = 'http://127.0.0.1:' + app.address().port;
  const requestApp = createApp(env, {origin: url, root: resolve('dist'), fetchImpl: async url => {
    if (url.endsWith('/ai-app/run')) { upstreamSubmissions++; return json({code: 0, data: {taskId: 'mock-task-' + upstreamSubmissions}}); }
    if (url.endsWith('/openapi/v2/query')) return json({status: 'SUCCESS', results: [{nodeId: '17', url: 'https://mock-audio.test/result.mp3'}]});
    if (url === 'https://mock-audio.test/result.mp3') return new Response(new Uint8Array([73,68,51,0,1]));
    throw Error('Unexpected external request: ' + url);
  }});
  app.on('request', requestApp.listeners('request')[0]);
  // The CLI still targets the real fixed origin; only the test transport redirects
  // to an ephemeral server and translates Origin for its normal CSRF checks.
  const fetchImpl = (target, init) => {
    assert.equal(new URL(target).origin, SITE_ORIGIN);
    const headers = new Headers(init.headers);
    if (headers.has('Origin')) { assert.equal(headers.get('Origin'), SITE_ORIGIN); headers.set('Origin', url); }
    return fetch(url + new URL(target).pathname + new URL(target).search, {...init, headers});
  };
  const cli = async (args, extra) => {
    const result = await invoke(root, args, {fetchImpl, ...extra});
    assert.equal(result.code, 0, args.join(' ') + ': ' + result.err);
    return result.data;
  };
  const password = 'test-only-long-password-2026';
  const signup = ['signup','--email','new@example.test','--password-stdin'];
  assert.equal((await invoke(root, signup, {fetchImpl, input: password})).code, 2);
  env.PUBLIC_REGISTRATION = 'true';
  assert.equal((await cli(signup, {input: password})).loggedIn, true);
  assert.equal((await cli(['account','show'])).profile.email, 'new@example.test');
  const invite = await createInvite(env.DB, 'cli@example.test', {role: 'admin'});
  await cli(['auth','accept','--invite',invite.token,'--password-stdin'], {input: password});
  assert.equal((await cli(['account','show'])).profile.email, 'cli@example.test');
  await cli(['login','--email','cli@example.test','--password-stdin'], {input: password});
  assert.equal((await cli(['account','show'])).profile.email, 'cli@example.test');
  await cli(['account','rename','命令行音乐人']); assert.equal((await cli(['auth','status'])).profile.name, '命令行音乐人');
  assert.equal((await cli(['health'])).ok, true);
  const abc = join(root, '旋律.abc'); await writeFile(abc, 'X:1\nT:测试\nM:4/4\nL:1/4\nK:C\nC D E F|');
  const uploaded = await cli(['assets','upload',abc,'--name','测试乐谱']);
  const downloaded = join(root, 'copy.abc'); await cli(['assets','download',uploaded.id,'--output',downloaded]);
  assert.deepEqual(await readFile(downloaded), await readFile(abc));
  await cli(['assets','rename',uploaded.id,'旋律收藏']);
  const denied = await invoke(root, ['api','DELETE','/api/assets/' + uploaded.id,'--yes'], {fetchImpl}); assert.equal(denied.code, 4);
  const workspace = (await cli(['workspaces','create','播客'])).workspace;
  await cli(['workspaces','rename',workspace.id,'声音工作区']);
  const job = (await cli(['speech','design','--text','你好 SANZO','--title','欢迎','--voice','deep','--request-key','integration-speech-0001'])).job;
  assert.equal(job.status, 'queued');
  const duplicate = await cli(['speech','design','--text','你好 SANZO','--title','欢迎','--voice','deep','--request-key','integration-speech-0001']);
  assert.equal(duplicate.job.id, job.id); assert.equal(upstreamSubmissions, 1);
  assert.equal((await cli(['jobs','wait',job.id])).job.status, 'succeeded');
  const song = join(root, 'voice.mp3'); await cli(['jobs','download',job.id,'--output',song]);
  assert.deepEqual([...await readFile(song)], [73,68,51,0,1]);
  const draft = (await cli(['jobs','save',job.id])).draft;
  await cli(['assets','rename','music-' + job.id,'我的配音']);
  await cli(['jobs','save',job.id]);
  assert.equal((await cli(['state','get','workspace'])).data.drafts[0].materialName, '我的配音');
  await cli(['workspaces','move',draft.id,workspace.id]);
  const album = (await cli(['albums','create','声音日记'])).album;
  await cli(['albums','update',album.id,'--description','十月']);
  const speechPublish = await invoke(root, ['releases','publish',job.id], {fetchImpl}); assert.equal(speechPublish.code, 1);
  // Seed a completed song without executing a paid music workflow.
  const input = JSON.stringify({model: 'ace-step', type: 'songs', title: '模拟歌曲', lyrics: '你好', styles: 'piano', duration: 90});
  await env.DB.prepare('UPDATE generations SET input=? WHERE id=?').bind(input, job.id).run();
  await cli(['jobs','save',job.id]);
  // Preserve user edits, while allowing the first speech draft to be reused as a song in this fixture.
  const state = await cli(['state','get','workspace']); state.data.drafts.find(d => d.id === draft.id).type = 'songs';
  await cli(['state','put','workspace','--data',JSON.stringify(state.data),'--revision',String(state.revision)]);
  await cli(['albums','add',album.id,draft.id]);
  assert.deepEqual((await cli(['albums','list'])).albums[0].tracks, [draft.id]);
  const image = join(root, 'cover.png'); await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=', 'base64'));
  await cli(['covers','upload','song',job.id,image]);
  const cover = join(root, 'saved.png'); await cli(['covers','download','song',job.id,'--output',cover]);
  assert.deepEqual(await readFile(cover), await readFile(image));
  assert.equal((await cli(['releases','publish',job.id])).published, true);
  assert.equal((await cli(['releases','list'])).tracks.length, 1);
  assert.equal((await cli(['releases','unpublish',job.id])).published, false);
  await cli(['assets','trash','music-' + job.id]);
  assert.ok((await cli(['trash','list'])).items.some(item => item.assetId === 'music-' + job.id));
  await cli(['trash','restore',draft.id]);
  await cli(['assets','trash',uploaded.id]);
  await cli(['assets','restore',uploaded.id]);
  await cli(['assets','trash',uploaded.id]);
  const guarded = await invoke(root, ['trash','purge',uploaded.id], {fetchImpl}); assert.equal(guarded.code, 2);
  await cli(['trash','purge',uploaded.id,'--yes']);
  assert.ok(!(await cli(['assets','list'])).assets.some(a => a.id === uploaded.id));
  await cli(['assets','trash','music-' + job.id]);
  await cli(['trash','empty','--yes']); assert.deepEqual((await cli(['trash','list'])).items, []);
  assert.deepEqual((await cli(['albums','list'])).albums[0].tracks, []);
  const user = (await cli(['admin','users'])).users.find(account => account.email === 'cli@example.test');
  assert.ok(user);
  await cli(['admin','user-update',user.id,'--quota-bytes','2147483648']);
  assert.equal((await cli(['account','show'])).storage.limit, 2147483648);
  assert.ok((await cli(['admin','invite','friend@example.test'])).url.includes('#invite='));
  await cli(['admin','overview']); await cli(['admin','events','--level','error']); await cli(['admin','tasks']);
  await cli(['admin','export','--output',join(root, 'diagnostics.json')]);
  assert.ok(JSON.parse(await readFile(join(root, 'diagnostics.json'), 'utf8')).overview);
  await cli(['albums','delete',album.id,'--yes']);
  assert.equal((await cli(['auth','logout'])).serverSessionRevoked, true);
  assert.equal((await invoke(root, ['account','show'], {fetchImpl})).code, 3);
});

test('plugin config emits reusable host settings without reading credentials', async t => {
  const root = await temporary(t);
  await writeConfig(configPath({XDG_CONFIG_HOME:root}), {cookie:cookieValue});
  for (const agent of ['codex','claude','cursor','vscode','generic']) {
    const {stdout} = await execute(process.execPath, ['cli/bin/sanzo.mjs','plugin','config',agent], {env:{...process.env, XDG_CONFIG_HOME:root}});
    assert.ok(!stdout.includes(cookieValue));
    const config = agent === 'codex'
      ? Object.fromEntries(stdout.trim().split('\n').slice(1).map(line => {
        const [key,value] = line.split(' = '); return [key, JSON.parse(value)];
      }))
      : JSON.parse(stdout)[agent === 'vscode' ? 'servers' : 'mcpServers'].sanzo;
    if (agent === 'codex') assert.match(stdout, /^\[mcp_servers\.sanzo\]/);
    assert.equal(config.command, process.execPath);
    assert.deepEqual(config.args, [resolve('cli/bin/sanzo.mjs'), 'mcp']);
  }
  assert.notEqual((await invoke(root,['plugin','config','unknown'])).code, 0);
});

async function mcp(root, requests, fetchImpl) {
  const input = requests.map(r => typeof r === 'string' ? r : JSON.stringify({jsonrpc:'2.0', ...r})).join('\n') + '\n';
  let output = '';
  const code = await run(['mcp'], {env:{XDG_CONFIG_HOME:root}, stdin:Readable.from([input]), fetchImpl,
    stdout:{write(data) { output += data; return true; }}});
  assert.equal(code, 0);
  assert.ok(!output.includes(cookieValue));
  return output.trim().split('\n').map(line => JSON.parse(line));
}
const call = (id, name, args = {}) => ({id, method:'tools/call', params:{name, arguments:args}});
const content = msg => JSON.parse(msg.result.content[0].text);

test('MCP handles discovery and malformed input, keeps credentials private and rejects unconfirmed tools', async t => {
  const root = await temporary(t);
  const messages = await mcp(root, [
    '{', {id:0, method:'initialize', params:{protocolVersion:'2025-06-18'}}, {method:'notifications/initialized'},
    {id:1, method:'server/discover'}, {id:2, method:'tools/list'}, call(3,'sanzo_status'), call(4,'sanzo_models'),
    call(5,'sanzo_job',{id:'../account'}), call(6,'sanzo_song',{styles:'jazz',instrumental:true,requestKey:jobId}),
    call(7,'sanzo_speech',{text:'hi',confirm:true,requestKey:jobId,path:'bad'}), call(8,'sanzo_delete'), {id:9,method:'ping'}
  ]);
  assert.equal(messages.shift().error.code,-32700);
  assert.deepEqual(messages.map(m => m.id), [0,1,2,3,4,5,6,7,8,9]);
  assert.equal(messages[0].result.protocolVersion, '2025-06-18');
  assert.ok(messages[1].result.supportedVersions.includes('2026-07-28'));
  assert.equal(messages[2].result.tools.length,7);
  assert.equal(content(messages[3]).loggedIn,false);
  assert.equal(content(messages[4]).models.length,4);
  for (const i of [5,6,7]) assert.equal(messages[i].result.isError,true);
  assert.equal(messages[8].error.code,-32602);
  assert.deepEqual(messages[9].result,{});
});

test('MCP reuses CLI inputs as literal text, limits responses and preserves generation keys', async t => {
  const root = await temporary(t), seen = [];
  await writeConfig(configPath({XDG_CONFIG_HOME:root}), {cookie:cookieValue});
  const fake = {id:jobId,status:'queued',input:{title:'Song', lyrics:cookieValue},providerResult:cookieValue};
  const messages = await mcp(root, [
    call(0,'sanzo_status'), call(1,'sanzo_jobs'), call(2,'sanzo_job',{id:jobId}),
    call(3,'sanzo_song',{styles:'@no-file',lyrics:'-',confirm:true,requestKey:jobId}),
    call(4,'sanzo_speech',{text:'@voice',voice:'deep',confirm:true,requestKey:analysisId}),
    call(5,'sanzo_assistant',{action:'lyrics',text:'@idea',confirm:true}),
    call(6,'sanzo_song',{styles:'jazz',instrumental:true,confirm:false,requestKey:jobId}),
    call(undefined,'sanzo_speech',{text:'silence',confirm:true,requestKey:jobId}),
    call(7,'sanzo_status')
  ], async (url, init) => {
    assert.equal(init.headers.get('cookie'),cookieValue);
    if (url.pathname === '/api/account') return seen.length ? json({error:{message:cookieValue}},401) : json({email:cookieValue});
    if (!init.body) return json({jobs:[fake],job:fake});
    const data = JSON.parse(init.body);
    seen.push(data);
    if (url.pathname === '/api/assistant') return json({result:{text:'lyrics',secret:cookieValue}});
    return json({job:{...fake,input:musicInput(data)}});
  });
  assert.equal(messages.length,8);
  assert.equal(content(messages[0]).loggedIn,true);
  assert.equal(content(messages[1]).jobs[0].title,'Song');
  assert.equal(content(messages[2]).id,jobId);
  assert.equal(content(messages[3]).requestKey,jobId);
  assert.equal(content(messages[4]).requestKey,analysisId);
  assert.deepEqual(content(messages[5]),{text:'lyrics'});
  assert.equal(messages[6].result.isError,true);
  assert.equal(content(messages[7]).loggedIn,false);
  assert.equal(seen.length,3);
  assert.equal(seen[0].styles,'@no-file');
  assert.equal(seen[0].lyrics,'-');
  assert.equal(seen[1].designText,'@voice');
  assert.equal(seen[2].text,'@idea');
});
