import test from 'node:test';
import assert from 'node:assert/strict';
import {openSite, register} from './site.mjs';
import {createInvite} from '../../server/auth.mjs';

const pass = 'browser-only-password';
const workspace = '**/api/state/workspace';
async function saved(page, action) {
  const response = page.waitForResponse(r => r.url().endsWith('/api/state/workspace') && ['PUT','PATCH'].includes(r.request().method()) && r.ok());
  await Promise.all([response, action()]);
}
async function blockWrites(route) {
  if (['PUT','PATCH'].includes(route.request().method())) await route.abort('internetdisconnected');
  else await route.continue();
}
function sampleAudio() {
  const length = 8000 * 10;
  const wav = Buffer.alloc(44 + length, 128);
  wav.write('RIFF'); wav.writeUInt32LE(36 + length, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(length, 40);
  return wav;
}

test('self-hosted browser journeys', {timeout: 180000}, async t => {
  const {openContext, origin, store, network, env} = await openSite(t);
  async function tab(t) {
    const context = await openContext();
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('dialog', dialog => dialog.accept());
    return {context, page};
  }

  await t.test('mobile home passes a prompt to the editor and retains the chosen theme', async t => {
    const context = await openContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/');
    await page.evaluate(() => localStorage.setItem('sanzo-workspace-theme', 'light'));
    await page.reload();
    await page.locator('#song-prompt').fill('凌晨四点，雨落下的声音');
    await page.locator('a.studio-entry[href="/create/"]').click();
    await page.waitForURL('**/create/');
    await page.waitForFunction(() => document.querySelector('#song-description')?.value === '凌晨四点，雨落下的声音');
    const theme = () => page.locator('html').getAttribute('data-theme');
    const toggle = page.locator('#theme-toggle');
    assert.equal(await theme(), 'dark');
    assert.equal(await toggle.getAttribute('aria-label'), '切换到浅色模式');
    await toggle.click();
    assert.equal(await theme(), 'light');
    await page.reload();
    await page.locator('#draft-list .draft-card').first().waitFor();
    assert.equal(await theme(), 'light');
    assert.equal(await page.locator('meta[name="color-scheme"]').getAttribute('content'), 'light');
    assert.equal(await toggle.getAttribute('aria-label'), '切换到深色模式');
    await toggle.click();
    assert.equal(await theme(), 'dark');
    assert.equal(await page.locator('[data-account-entry]').count(),1);
    assert.equal(await page.locator('#song-description').evaluate(el => el.getBoundingClientRect().right <= innerWidth),true);
    assert.deepEqual(errors,[]);
  });

  await t.test('sidebar plugin setup selects a client, copies the right prompt and offers manual copy', async t => {
    const {page} = await tab(t);
    await page.setViewportSize({width:1366,height:768});
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => {
        if (window.denyCopy) throw new Error('denied');
        window.copied = text;
      }}});
    });
    await page.goto(origin + '/explore/');
    await page.locator('#theme-toggle').click();
    await page.locator('.sidebar-link[href="/plugins/"]').click();
    await page.waitForURL('**/plugins/');
    const theme = () => page.locator('html').getAttribute('data-theme');
    assert.equal(await theme(), 'light');
    await page.locator('.sidebar-link[aria-current=page][href="/plugins/"]').waitFor();
    const copy = page.locator('[data-copy="install-prompt"]');
    for (const key of ['codex','claude','cursor','vscode','generic']) {
      await page.locator('[data-agent="' + key + '"]').click();
      const prompt = await page.locator('#install-prompt').textContent();
      assert.ok(prompt.includes('sanzo plugin config ' + key));
      assert.match(prompt, /sanzo login/);
      await copy.click();
      assert.equal(await page.evaluate(() => window.copied), prompt);
      assert.equal(await copy.innerText(), '已复制');
    }
    await page.getByText('手动安装与配置',{exact:true}).click();
    await page.locator('[data-copy="step-2"]').click();
    assert.equal(await page.evaluate(() => window.copied), 'sanzo plugin config generic');
    await page.evaluate(() => { window.denyCopy = true; });
    await page.locator('[data-copy="check-prompt"]').click();
    assert.equal(await page.evaluate(() => getSelection().toString()), await page.locator('#check-prompt').textContent());
    await page.locator('.sidebar-home').click();
    await page.locator('a[href="/explore/"]').first().click();
    await page.waitForURL('**/explore/');
    assert.equal(await theme(), 'dark');
    await page.setViewportSize({width:375,height:812});
    await page.locator('.mobile-menu-toggle').click();
    await page.locator('.sidebar-link[href="/plugins/"]').click();
    await page.waitForURL('**/plugins/');
    await page.getByText('手动安装与配置',{exact:true}).click();
    assert.equal(await theme(), 'dark');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });

  await t.test('personal compute setup is available to admins only', async t => {
    const {page,context} = await tab(t);
    await page.goto(origin+'/plugins/');
    assert.equal(await page.locator('#studio-guide').isVisible(),false);
    const invite = await createInvite(env.DB,'studio-admin@example.test',{role:'admin'});
    const response = await context.request.post(origin+'/api/auth/accept',{data:{token:invite.token,password:pass}});
    assert.equal(response.ok(),true);
    await page.reload();
    await page.locator('#studio-guide').waitFor();
    await page.locator('#refresh-studio').click();
    await page.waitForFunction(() => document.querySelector('#studio-state').textContent.includes('未连接'));
    await page.locator('#studio-guide summary').click();
    assert.equal(await page.locator('#studio-start').textContent(),'sanzo colab start --minutes 30');
  });

  await t.test('late releases update album choices without replacing the active editor', async t => {
    const {page} = await tab(t);
    const pending = Promise.withResolvers();
    await page.route('**/api/releases', route => pending.resolve(route));
    await page.goto(origin + '/create/#library');
    await page.locator('[data-open-album]').first().click();
    await page.locator('[data-edit-album]').first().click();
    const search = page.locator('#album-search');
    await search.fill('Late arrival');
    const route = await pending.promise;
    await route.fulfill({json:{tracks:[{id:'release-late',title:'Late arrival',artist:'Test'}]}});
    await page.locator('[data-choose-song="release-late"]').waitFor({state:'attached'});
    assert.equal(await search.inputValue(),'Late arrival');
    assert.equal(await search.evaluate(field => document.activeElement === field),true);
    await page.locator('[data-cancel-album]').click();
    await page.locator('[data-albums-back]').click();
    await page.locator('[data-open-album]').first().waitFor();
  });

  await t.test('guest idea survives signup, first favorite survives reload', async t => {
    const {page, context} = await tab(t);
    await page.goto(origin + '/create/');
    await page.locator('#song-description').fill('A melody from the train');
    await page.getByRole('link', {name:'登录或注册'}).click();
    await page.locator('[data-auth-mode="register"]').click();
    await page.locator('#email').fill('listener@example.test');
    await page.locator('#password').fill(pass);
    await page.locator('#submit').click();
    await page.waitForURL('**/create/**');
    await page.waitForFunction(() => document.querySelector('#song-description')?.value === 'A melody from the train');
    const user = (await (await context.request.get(origin + '/api/auth/session')).json()).user;
    await page.locator('[data-account-entry]').waitFor();
    await page.waitForFunction(async () => (await (await fetch('/api/state/workspace')).json()).data?.form?.description === 'A melody from the train');
    await page.goto(origin + '/explore/');
    const favorite = page.getByRole('button',{name:'收藏 Midnight in Paris',exact:true}).first();
    await saved(page, () => favorite.click());
    await page.reload();
    await page.getByRole('button',{name:'取消收藏 Midnight in Paris',exact:true}).first().waitFor();
    assert.ok((await store.document(user.id,'workspace')).data.liked.includes('jazz'));
  });

  await t.test('invitation signs in immediately and a returning member keeps guest lyrics', async t => {
    const {context, page} = await tab(t);
    const email = 'invited@example.test';
    const invite = await createInvite(env.DB,email);
    await page.goto(origin + '/login/?next=%2Fcreate%2F#invite=' + invite.token);
    await page.locator('#password').fill(pass);
    await page.getByRole('button',{name:'设置密码并登录'}).click();
    await page.waitForURL('**/create/**');
    assert.equal((await (await context.request.get(origin + '/api/auth/session')).json()).user.id, invite.userId);
    await context.request.post(origin + '/api/auth/logout');
    await page.reload();
    await page.locator('#song-description').fill('Guest lyrics for a returning member');
    await page.getByRole('link',{name:'登录或注册'}).click();
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(pass);
    await page.locator('#submit').click();
    await page.waitForURL('**/create/**');
    await page.waitForFunction(() => document.querySelector('#song-description')?.value === 'Guest lyrics for a returning member');
    await page.waitForFunction(async () => (await (await fetch('/api/state/workspace')).json()).data?.form?.description === 'Guest lyrics for a returning member');
  });

  await t.test('offline retry, two-tab draft recovery, account isolation', async t => {
    const {context,page} = await tab(t);
    const owner = await register(context, origin, 'writer@example.test');
    await page.goto(origin + '/create/');
    const input = page.locator('#song-description');
    await saved(page, () => input.fill('Published form'));
    await page.route(workspace, blockWrites);
    await input.fill('First unsubmitted verse');
    await page.getByRole('button',{name:'重试保存'}).waitFor();
    await page.unroute(workspace, blockWrites);
    await saved(page, () => page.getByRole('button',{name:'重试保存'}).click());
    assert.equal((await store.document(owner,'workspace')).data.form.description, 'First unsubmitted verse');

    const second = await context.newPage();
    await second.goto(origin + '/create/');
    await second.waitForFunction(() => document.querySelector('#song-description')?.value === 'First unsubmitted verse');
    network.failWorkspaceWrites = true;
    t.after(() => { network.failWorkspaceWrites = false; });
    await context.setOffline(true);
    await input.fill('Offline tab one');
    await second.locator('#song-description').fill('Offline tab two');
    await second.getByRole('button',{name:'重试保存'}).waitFor();
    await second.close();
    await context.setOffline(false);
    await page.reload();
    const panel = page.locator('#draft-recovery');
    await panel.locator('summary').click();
    await panel.locator('pre').filter({hasText:'Offline tab two'}).waitFor();
    await panel.getByRole('button',{name:'丢弃这份本机草稿'}).click();
    await panel.locator('pre').filter({hasText:'Offline tab one'}).waitFor();
    assert.equal(await input.inputValue(), 'First unsubmitted verse');
    const other = await register(context, origin, 'another@example.test');
    network.failWorkspaceWrites = false;
    await panel.getByRole('button',{name:'恢复到编辑器'}).click();
    await page.getByText('登录账号已切换，请刷新后继续。',{exact:true}).waitFor();
    assert.equal((await store.document(other,'workspace')).data, null);
    await page.reload();
    await page.locator('#tab-library').click();
    assert.equal(await panel.isVisible(), false);
    await context.request.post(origin + '/api/auth/login', {data:{email:'writer@example.test',password:pass}});
    await page.reload();
    await page.locator('#tab-create').click();
    await panel.locator('summary').click();
    await saved(page, () => panel.getByRole('button',{name:'恢复到编辑器'}).click());
    assert.equal((await store.document(owner,'workspace')).data.form.description,'Offline tab one');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#song-description')?.value === 'Offline tab one');
    assert.equal(await panel.isVisible(), false);
  });

  await t.test('drafts, materials and trash retain off-page works and update after restore', async t => {
    const {page,context} = await tab(t);
    const owner = await register(context, origin, 'pages@example.test');
    const drafts = Array.from({length:78}, (_, i) => ({
      id:'piece-' + i, title:'Piece ' + i, type:'songs', workspace:'default',
      assetId:'audio-' + i, kind:'generated', trashed:i >= 52,
      lyrics:i === 51 ? 'A forgotten refrain' : 'verse', description:'Piano ' + i
    }));
    await store.save(owner,'workspace',{drafts,albums:[],liked:[]},0);
    await page.goto(origin + '/create/');
    const cards = page.locator('#draft-list .draft-card');
    const pages = page.getByLabel('作品页码');
    await pages.selectOption({index:2});
    assert.equal(await cards.count(),2);
    await page.locator('[data-draft-scope="abc"]').click();
    assert.equal(await cards.count(),0);
    await page.locator('[data-draft-scope="all"]').click();
    assert.equal(await cards.first().getAttribute('data-creation-id'),'piece-0');
    await page.locator('#draft-search').fill('FORGOTTEN');
    assert.equal(await cards.count(),1);
    await saved(page, () => page.locator('[data-edit-draft="piece-51"]').click());
    assert.equal(await page.locator('#song-description').inputValue(),'Piano 51');
    await page.locator('#draft-search').clear();
    await page.locator('#app-sidebar a[href="/create/#materials"]').click();
    await page.getByLabel('素材页码').selectOption({index:2});
    assert.equal(await page.locator('#upload-list .upload-file').count(),2);
    await page.locator('#upload-search').fill('Piece 51');
    await saved(page, () => page.locator('[data-upload-remove="piece-51"]').click());
    assert.equal(await page.locator('#material-trash-count').textContent(),'27');
    await page.locator('#material-tab-trash').click();
    await page.getByLabel('回收站页码').selectOption({index:1});
    assert.equal(await page.locator('.trash-item').count(),2);
    await page.locator('#trash-search').fill('Piece 51');
    await saved(page, () => page.locator('[data-trash-restore="piece-51"]').click());
    const savedDrafts = (await store.document(owner,'workspace')).data.drafts;
    assert.equal(savedDrafts.length,78);
    assert.equal(savedDrafts[51].trashed,false);
    assert.equal(savedDrafts[52].trashed,true);
    await page.locator('#material-tab-all').click();
    await page.locator('#upload-list [data-material-id="piece-51"]').waitFor();
  });

  await t.test('listening continues in the original album with real audio progress', async t => {
    const {page,context} = await tab(t);
    const owner = await register(context,origin,'player@example.test');
    const drafts = Array.from({length:23}, (_, i) => ({id:'demo-' + i, title:'Demo ' + i, kind:'demo'}));
    await store.save(owner,'workspace',{drafts,albums:[
      {id:'one',title:'One',tracks:['blue',...drafts.map(d => d.id),'sunset','jazz']},{id:'two',title:'Two',tracks:['sunset','afterglow']}
    ]},0);
    await page.route('**/api/releases/*/audio', route => route.fulfill({contentType:'audio/wav',body:sampleAudio()}));
    await page.goto(origin + '/create/#library');
    await page.locator('[data-open-album="one"]').click();
    await page.locator('[data-play-album="one"]').click();
    await page.waitForFunction(() => document.querySelector('#current-time')?.textContent === '0:01');
    assert.equal(await page.locator('.album-song').count(),25);
    await page.locator('.album-song [data-play="sunset"]').click();
    await page.locator('[data-albums-back]').click();
    await page.locator('[data-open-album="two"]').click();
    await page.locator('#next').click();
    await page.waitForFunction(() => document.querySelector('#player-title')?.textContent === 'Midnight in Paris');
  });
});
