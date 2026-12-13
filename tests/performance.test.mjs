import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {createPlaybackClock} from '../dist/playback-clock.js';

test('playback UI has no idle timer, sleeps when hidden and catches up on return',()=>{
 const page=new EventTarget();page.hidden=false;
 const callbacks=new Map();let scheduled=0,updates=0;
 const clock=createPlaybackClock(()=>updates++,{page,schedule:callback=>{callbacks.set(++scheduled,callback);return scheduled;},cancel:id=>callbacks.delete(id)});
 assert.equal(callbacks.size,0);
 clock.setPlaying(true);clock.setPlaying(true);
 assert.equal(scheduled,1);assert.equal(callbacks.size,1);
 [...callbacks.values()][0]();assert.equal(updates,1);
 page.hidden=true;page.dispatchEvent(new Event('visibilitychange'));
 assert.equal(callbacks.size,0);
 page.hidden=false;page.dispatchEvent(new Event('visibilitychange'));
 assert.equal(updates,2);assert.equal(callbacks.size,1);
 clock.setPlaying(false);assert.equal(callbacks.size,0);
 page.dispatchEvent(new Event('visibilitychange'));assert.equal(updates,2);
 clock.setPlaying(true);clock.destroy();assert.equal(callbacks.size,0);
 page.dispatchEvent(new Event('visibilitychange'));assert.equal(updates,2);
});

const loaderSource=await readFile(new URL('../dist/abc-library.js',import.meta.url),'utf8');
function loader(){
 const scripts=[],timers=new Map();
 const context=vm.createContext({document:{createElement:()=>({remove(){this.removed=true;}}),head:{append:script=>scripts.push(script)}},setTimeout:callback=>{timers.set(timers.size+1,callback);return timers.size;},clearTimeout:id=>timers.delete(id)});
 vm.runInContext(loaderSource.replace('export function','function')+'\nthis.load=loadABCLibrary;',context);
 return {context,scripts,timers,load:context.load};
}
test('ABC library loads only on demand and shares one request',async()=>{
 const l=loader();assert.equal(l.scripts.length,0);
 const first=l.load(),second=l.load();assert.equal(first,second);assert.equal(l.scripts.length,1);
 l.context.ABCJS={renderAbc(){}};l.scripts[0].onload();
 assert.equal(await first,l.context.ABCJS);assert.equal(await l.load(),l.context.ABCJS);
 assert.equal(l.scripts.length,1);assert.equal(l.timers.size,0);
});
test('a failed ABC download can be retried without reloading the page',async()=>{
 const l=loader(),failed=l.load();l.scripts[0].onerror();
 await assert.rejects(failed,/加载失败/);assert.equal(l.scripts[0].removed,true);
 const next=l.load();assert.equal(l.scripts.length,2);
 l.context.ABCJS={};l.scripts[1].onload();assert.equal(await next,l.context.ABCJS);
});

const cloudBundle=await build({entryPoints:[fileURLToPath(new URL('../dist/cloud-state.js',import.meta.url))],bundle:true,write:false,format:'iife',globalName:'cloud',plugins:[{name:'frontend-root',setup(b){b.onResolve({filter:/^\/state-merge\.js$/},()=>({path:fileURLToPath(new URL('../dist/state-merge.js',import.meta.url))}));}}]});
function cloud(){
 const page=new EventTarget();page.hidden=false;page.querySelector=()=>null;
 const requests=[],context=vm.createContext({window:new EventTarget(),document:page,CustomEvent,setTimeout:()=>1,clearTimeout(){},fetch:(path,options)=>new Promise((resolve,reject)=>requests.push({path,options,reject,resolve:(result,status=200)=>resolve({ok:status<400,status,json:async()=>result})}))});
 vm.runInContext(cloudBundle.outputFiles[0].text,context);
 return {api:context.cloud,requests};
}
test('concurrent state consumers wait for one loaded response instead of empty fallback',async()=>{
 const c=cloud(),first=c.api.openCloudState('workspace'),second=c.api.openCloudState('workspace');
 await c.api.flushCloudState('workspace');
 assert.equal(c.requests.length,1);
 c.requests[0].resolve({data:{drafts:[{id:'saved'}]},revision:1});
 const [a,b]=await Promise.all([first,second]);assert.equal(a.drafts[0].id,'saved');assert.equal(b.drafts[0].id,'saved');
 a.drafts[0].id='changed';assert.equal(b.drafts[0].id,'saved');
});
test('typing reuses the collection snapshot and retains edits arriving during a save',async()=>{
 const {api,requests}=cloud();
 const opening=api.openCloudState('workspace');
 const data={drafts:[{id:'song',lyrics:'original'}],albums:[{id:'favorites',tracks:['song']}],form:{lyrics:'draft'}};
 requests[0].resolve({ownerId:'owner',revision:3,data});
 const local=await opening;
 local.voiceLibrary=[{id:'voice',name:'New voice'}];
 api.saveCloudState('workspace',local);
 const before=api.peekCloudState('workspace');
 local.form.lyrics='first verse';
 api.saveWorkspaceForm(local);
 assert.equal(api.peekCloudState('workspace').drafts,before.drafts);
 assert.equal(before.form.lyrics,'draft');
 const saving=api.flushCloudState('workspace');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(JSON.parse(requests[1].options.body).data.form.lyrics,'first verse');
 local.form.lyrics='second verse';
 api.saveWorkspaceForm(local);
 local.form.lyrics='subsequent local mutation';
 requests[1].resolve({revision:4});
 await new Promise(resolve=>setImmediate(resolve));
 const sent=JSON.parse(requests[2].options.body);
 assert.equal(sent.revision,4);
 assert.equal(sent.data.form.lyrics,'second verse');
 assert.deepEqual(sent.data.drafts,data.drafts);
 assert.deepEqual(sent.data.voiceLibrary,local.voiceLibrary);
 assert.equal(requests[2].options.headers['X-Sanzo-Account'],'owner');
 requests[2].resolve({revision:5});
 await saving;
 assert.equal(api.cloudDocument('workspace').form.lyrics,'second verse');
 assert.deepEqual(Object.keys(api.exportPending()),[]);
});

test('form patches preserve queued collection edits, even after a failed full save',async()=>{
 const {api,requests}=cloud();
 const opening=api.openCloudState('workspace');
 const data={form:{lyrics:'old'},drafts:[{id:'a'}],albums:[]};
 requests[0].resolve({ownerId:'user',revision:2,supportsFormPatch:true,data});
 const local=structuredClone(await opening);
 local.form.lyrics='next';
 api.saveWorkspaceForm(local);
 const saving=api.flushCloudState('workspace');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests[1].options.method,'PATCH');
 assert.equal(requests[1].options.headers['X-Sanzo-Account'],'user');
 assert.deepEqual(JSON.parse(requests[1].options.body),{form:{lyrics:'next'},revision:2});
 local.albums.push({id:'first',tracks:['a']});
 api.saveCloudState('workspace',local);
 local.form.lyrics='newer';
 api.saveWorkspaceForm(local);
 requests[1].resolve({revision:3});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests[2].options.method,'PUT');
 assert.deepEqual(JSON.parse(requests[2].options.body),{data:local,revision:3});
 local.form.lyrics='last';
 api.saveWorkspaceForm(local);
 requests[2].reject(Error('lost connection'));
 await assert.rejects(saving,/lost connection/);
 const retry=api.retryCloudState('workspace');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests[3].options.method,'PUT');
 assert.deepEqual(JSON.parse(requests[3].options.body),{data:local,revision:3});
 requests[3].resolve({revision:4});
 await retry;
});

test('a rolling server downgrade retries an unsupported form patch as a full save',async()=>{
 const {api,requests}=cloud();
 const opening=api.openCloudState('workspace');
 requests[0].resolve({ownerId:'one',revision:1,supportsFormPatch:true,data:{drafts:[],albums:[]}});
 const local=structuredClone(await opening);
 local.form={lyrics:'line'};
 api.saveWorkspaceForm(local);
 const saving=api.flushCloudState('workspace');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests[1].options.method,'PATCH');
 requests[1].resolve({},405);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests[2].options.method,'PUT');
 assert.deepEqual(JSON.parse(requests[2].options.body),{data:local,revision:1});
 requests[2].resolve({revision:2});
 await saving;
});

test('a concurrent album change merges with a form edit without dropping either',async()=>{
 const {api,requests}=cloud();
 const original={form:{lyrics:'old'},drafts:[{id:'a'}],albums:[]};
 const opening=api.openCloudState('workspace');
 requests[0].resolve({revision:1,data:original,ownerId:'user',supportsFormPatch:true});
 const local=await opening;
 local.form.lyrics='new lyrics';
 api.saveWorkspaceForm(local);
 const saving=api.flushCloudState('workspace');
 await new Promise(resolve=>setImmediate(resolve));
 const albums=[{id:'album',tracks:['a']}];
 assert.equal(requests[1].options.method,'PATCH');
 requests[1].resolve({current:{revision:2,data:{...original,albums}}},409);
 await new Promise(resolve=>setImmediate(resolve));
 const merged=JSON.parse(requests[2].options.body);
 assert.equal(requests[2].options.method,'PUT');
 assert.equal(merged.revision,2);
 assert.deepEqual(merged.data,{...original,albums,form:{lyrics:'new lyrics'}});
 requests[2].resolve({revision:3});
 await saving;
 assert.equal(api.cloudDocument('workspace').revision,3);
});

test('background refresh shares a request and cannot overwrite edits made during loading',async()=>{
 const c=cloud(),opened=c.api.openCloudState('workspace');c.requests[0].resolve({data:{drafts:[]},revision:1});await opened;
 const first=c.api.refreshCloudState('workspace'),second=c.api.refreshCloudState('workspace');assert.equal(c.requests.length,2);
 c.api.saveCloudState('workspace',{drafts:[{id:'local-edit'}]});
 c.requests[1].resolve({data:{drafts:[{id:'remote'}]},revision:2});await Promise.all([first,second]);
 assert.equal(c.api.peekCloudState('workspace').drafts[0].id,'local-edit');
});

test('retrying a failed first read restores the server state without a write',async()=>{
 const {api,requests}=cloud(),opened=api.openCloudState('uploads',{items:[]});
 requests[0].reject(Error('offline'));await opened;
 assert.equal(api.cloudSyncStatuses()[0].operation,'read');
 assert.deepEqual(Object.keys(api.exportPending()),[]);
 const first=api.retryCloudState('uploads'),second=api.retryCloudState('uploads');
 assert.equal(requests.length,2);assert.equal(requests[1].options.method??'GET','GET');
 requests[1].resolve({revision:4,data:{items:[{id:'existing'}]}});await Promise.all([first,second]);
 assert.equal(api.cloudStateReady('uploads'),true);assert.equal(api.peekCloudState('uploads').items[0].id,'existing');
 assert.equal(api.cloudSyncStatuses()[0].status,'saved');assert.equal(requests.length,2);
});

test('refresh recovery clears the error even when the remote revision is unchanged',async()=>{
 const {api,requests}=cloud(),opened=api.openCloudState('workspace');
 requests[0].resolve({revision:2,ownerId:'writer',data:{drafts:[{id:'local'}]}});await opened;
 const failed=api.refreshCloudState('workspace');requests[1].reject(Error('offline'));await failed;
 assert.equal(api.cloudSyncStatuses()[0].status,'error');
 const retry=api.retryCloudState('workspace');
 assert.equal(requests[2].options.headers['X-Sanzo-Revision'],'2');
 assert.equal(requests[2].options.headers['X-Sanzo-Account'],'writer');
 requests[2].resolve({revision:2,unchanged:true});await retry;
 assert.equal(api.peekCloudState('workspace').drafts[0].id,'local');
 assert.equal(api.cloudSyncStatuses()[0].status,'saved');assert.deepEqual(Object.keys(api.exportPending()),[]);
});

test('a failed write remains exportable and retry resends the latest edit',async()=>{
 const {api,requests}=cloud(),opened=api.openCloudState('workspace');
 requests[0].resolve({revision:3,data:{title:'original'}});await opened;
 api.saveCloudState('workspace',{title:'first edit'});
 const failed=api.flushCloudState('workspace');await new Promise(resolve=>setImmediate(resolve));
 requests[1].reject(Error('offline'));await assert.rejects(failed,/offline/);
 assert.equal(api.cloudSyncStatuses()[0].operation,'save');assert.equal(api.exportPending().workspace.title,'first edit');
 api.saveCloudState('workspace',{title:'latest edit'});const retry=api.retryCloudState('workspace');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests[2].options.method,'PUT');
 assert.deepEqual(JSON.parse(requests[2].options.body),{data:{title:'latest edit'},revision:3});
 requests[2].resolve({revision:4});await retry;
 assert.equal(api.cloudSyncStatuses()[0].status,'saved');assert.deepEqual(Object.keys(api.exportPending()),[]);
});

test('checking a voice sample uses HEAD and never reads an audio body',async()=>{
 const source=await readFile(new URL('../dist/training-audio-store.js',import.meta.url),'utf8');
 const requests=[],context=vm.createContext({fetch:async(path,options)=>{requests.push({path,options});return{ok:true,blob(){throw Error('unexpected full download');}};}});
 vm.runInContext(source.replace(/^import .*\r?\n/,'').replaceAll('export ', '')+'\nthis.check=checkAudio;',context);
 assert.equal(await context.check('sample /?#'),true);
 assert.equal(requests[0].path,'/api/assets/sample%20%2F%3F%23');assert.equal(requests[0].options.method,'HEAD');
});
