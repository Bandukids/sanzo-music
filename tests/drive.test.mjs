import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readdir,rm,rename} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {authorize} from '../scripts/google-drive.mjs';
import {DriveBucket} from '../server/drive-bucket.mjs';
import {readSetting,writeSetting,mediaBucket,migrateMedia,initializeDriveSite} from '../server/drive-storage.mjs';
import {initializeMedia,FileBucket} from '../server/file-bucket.mjs';
import {selfHostedStorage} from '../server/self-hosted-storage.mjs';
import {backupStorage,restoreStorage} from '../server/backup.mjs';
import {handleLibrary} from '../server/library.mjs';
import {albumQueue,audioCache} from '../dist/album-playback.js';

const client={client_id:'test.apps.googleusercontent.com',client_secret:'fixture'};
const credentials={...client,refresh_token:'fixture',folderId:'folder123'};
const folder={id:credentials.folderId,mimeType:'application/vnd.google-apps.folder',capabilities:{canAddChildren:true},
 appProperties:{sanzoMedia:'v1'},shared:false,trashed:false};
const sum=data=>createHash('sha256').update(data).digest('hex');
function fakeDrive(){
 const files=new Map();
 let pending;
 const state={refreshes:0,uploads:0,checks:0,corrupt:false,offline:false,shared:false,wrongRange:false,files};
 state.fetch=async (input,options)=>{
  const url=new URL(input);
  if(state.offline)throw Error('offline');
  if(url.hostname==='oauth2.googleapis.com'){
   state.refreshes++;
   return Response.json({access_token:'temporary',expires_in:3600});
  }
  assert.equal(url.origin,'https://www.googleapis.com');
  assert.equal(options.headers.Authorization,'Bearer temporary');
  assert.equal(options.redirect,'error');
  if(url.pathname.startsWith('/upload/')){
   if(options.method==='POST'){
    pending=JSON.parse(options.body);
    return new Response(null,{headers:{Location:'https://www.googleapis.com/upload/drive/v3/files?upload_id=1'}});
   }
   const buffer=Buffer.from(await new Response(options.body).arrayBuffer());
   assert.equal(buffer.length,Number(options.headers['Content-Length']));
   const meta={...pending,id:'media-'+(++state.uploads),size:String(buffer.length),sha256Checksum:sum(buffer),shared:false,trashed:false};
   files.set(meta.id,{meta,buffer});
   return Response.json(meta);
  }
  if(url.pathname.endsWith('/files')){
   if(options.method==='POST')return Response.json(folder);
   const q=url.searchParams.get('q');
   assert.ok(q.includes("'folder123' in parents"));
   const matches=Array.from(files.values()).filter(f=>!f.meta.trashed&&q.includes(f.meta.appProperties.sanzoKey));
   return Response.json({files:matches.map(f=>f.meta)});
  }
  const id=url.pathname.split('/').at(-1);
  if(id===folder.id){state.checks++;return Response.json({...folder,shared:state.shared});}
  const entry=files.get(id);
  if(!entry)return new Response(null,{status:404});
  if(options.method==='PATCH'){
   assert.deepEqual(JSON.parse(options.body),{trashed:true});
   entry.meta.trashed=true;
   return Response.json({trashed:true});
  }
  assert.equal(url.searchParams.get('alt'),'media');
  const bytes=state.corrupt?Buffer.alloc(entry.buffer.length):entry.buffer;
  if(options.headers.Range&&!state.wrongRange){
   const [from,to]=options.headers.Range.slice(6).split('-').map(Number);
   return new Response(bytes.subarray(from,to+1),{status:206,headers:{'Content-Range':'bytes '+from+'-'+to+'/'+bytes.length}});
  }
  return new Response(bytes);
 };
 return state;
}

test('desktop sign-in validates state, PKCE and requests only per-file access',async()=>{
 let challenge,callback;
 const result=await authorize(client,async link=>{
  const query=new URL(link).searchParams;
  assert.equal(query.get('scope'),'https://www.googleapis.com/auth/drive.file');
  challenge=query.get('code_challenge');
  callback=query.get('redirect_uri');
  assert.ok(callback.startsWith('http://127.0.0.1:'));
  assert.equal((await fetch(callback+'?state=wrong&code=bad')).status,400);
  assert.equal((await fetch(callback+'?code=good&state='+query.get('state'))).status,200);
 },async(url,{body})=>{
  assert.equal(url,'https://oauth2.googleapis.com/token');
  assert.equal(body.get('code'),'good');
  assert.equal(body.get('redirect_uri'),callback);
  assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'),challenge);
  return Response.json({access_token:'temporary',refresh_token:'fixture',scope:'https://www.googleapis.com/auth/drive.file'});
 });
 assert.deepEqual(result,{...client,refresh_token:'fixture'});
});

test('Drive streams ranges, rejects wrong ranges and shared folders, and trashes only its object',async()=>{
 const mock=fakeDrive(),bucket=new DriveBucket(credentials,mock.fetch);
 await Promise.all([bucket.check(),bucket.check(),bucket.check()]);
 assert.equal(mock.checks,1);assert.equal(mock.refreshes,1);
 const info=await bucket.put('test/one',Buffer.from('abcdef'),{httpMetadata:{contentType:'audio/mpeg'}});
 assert.equal(info.etag,sum('abcdef'));
 assert.equal(await (await bucket.get('test/one',{range:{offset:2,length:3}})).text(),'cde');
 await assert.rejects(bucket.put('test/one',Buffer.from('x')),/已存在/);
 mock.wrongRange=true;
 await assert.rejects(bucket.get('test/one',{range:{offset:2,length:3}}),/Google Drive/);
 await bucket.delete('test/one');
 assert.equal(await bucket.head('test/one'),null);
 assert.equal(mock.files.get(info.id).meta.trashed,true);
 mock.shared=true;
 await assert.rejects(bucket.check(true),/Google Drive/);
 mock.offline=true;
 await assert.rejects(bucket.head('unknown'),/Google Drive/);
});

test('a Drive-only install checks authorization before creating a database and never needs a media disk',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'sanzo-drive-new-')),mock=fakeDrive();
 t.after(()=>rm(directory,{recursive:true,force:true,maxRetries:4}));
 const install=()=>initializeDriveSite(directory,mock.fetch);
 await assert.rejects(install(),/drive:connect/);
 await writeSetting(directory,'drive-auth.json',credentials);
 mock.offline=true;
 await assert.rejects(install(),/不可用/);
 assert.deepEqual(await readdir(directory),['drive-auth.json']);
 mock.offline=false;
 await install();
 assert.equal((await readSetting(directory,'drive-active.json')).verified,0);
 const bucket=await mediaBucket(directory,{MEDIA_BACKEND:'google-drive'},mock.fetch);
 assert.equal(bucket.backend,'google-drive');
 await bucket.put('first',Buffer.from('new music'));
 assert.equal(await (await bucket.get('first')).text(),'new music');
 const files=await readdir(directory);
 assert.ok(files.includes('sanzo.sqlite')&&!files.includes('media'));
 await assert.rejects(install(),/已有其他文件/);
 await rename(join(directory,'sanzo.sqlite'),join(directory,'offline.sqlite'));
 await assert.rejects(selfHostedStorage({DATA_DIR:directory}),/拒绝自动创建空库/);
 assert.ok(!(await readdir(directory)).includes('sanzo.sqlite'));
});

test('migration cannot silently initialize a missing production database',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'sanzo-drive-missing-'));
 t.after(()=>rm(directory,{recursive:true,force:true,maxRetries:4}));
 await writeSetting(directory,'drive-auth.json',credentials);
 const script=fileURLToPath(new URL('../scripts/google-drive.mjs',import.meta.url));
 for(const apply of [false,true]){
  const result=spawnSync(process.execPath,[script,'migrate',...(apply?['--apply']:[])],{env:{...process.env,DATA_DIR:directory},encoding:'utf8'});
  assert.equal(result.status,apply?1:0);
  assert.match(result.stdout+result.stderr,/未找到站点数据库/);
  assert.deepEqual(await readdir(directory),['drive-auth.json']);
 }
});

test('copy, verify and activate Drive, then play, upload and back up with original disk detached', async t=>{
 const root=await mkdtemp(join(tmpdir(),'sanzo-drive-')),directory=join(root,'db'),media=join(root,'media');
 const config={DATA_DIR:directory,MEDIA_ROOT:media,MEDIA_STORAGE_ID:await initializeMedia(media)};
 const env=await selfHostedStorage(config);
 t.after(async()=>{await env.runtime.dispose();await rm(root,{recursive:true,force:true,maxRetries:4});});
 const db=env.DB,source=env.BUCKET,mock=fakeDrive(),target=new DriveBucket(credentials,mock.fetch);
 const request=(user,id,options={})=>handleLibrary(new Request('https://sanzo.test/api/assets/'+id,{...options,
  headers:{'oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@example.test',...options.headers}}),env);
 const upload={method:'PUT',headers:{'Content-Type':'audio/mpeg','Content-Length':'6','X-File-Name':'sample.mp3','X-Asset-Kind':'upload-music'},body:'abcdef'};
 assert.equal((await request('alice','first',upload)).status,201);
 await writeSetting(directory,'drive-auth.json',credentials);
 const move=()=>migrateMedia({directory,db,source,target});
 await assert.rejects(mediaBucket(directory,{MEDIA_BACKEND:'google-drive'},mock.fetch),/拒绝回退/);
 mock.corrupt=true;
 await assert.rejects(move(),/回读校验失败/);
 assert.equal(await readSetting(directory,'drive-active.json'),null);
 assert.equal(await (await request('alice','first')).text(),'abcdef');
 mock.corrupt=false;
 mock.offline=true;
 await assert.rejects(move(),/Google Drive/);
 mock.offline=false;
 assert.deepEqual(await move(),{copied:0,verified:1});
 assert.equal(mock.uploads,1);
 await rename(media,join(root,'original'));
 env.BUCKET=await mediaBucket(directory,config,mock.fetch);
 assert.equal(env.BUCKET.backend,'google-drive');
 const queries=[],prepare=db.prepare.bind(db);
 db.prepare=sql=>{queries.push(sql);return prepare(sql);};
 const range=await request('alice','first',{headers:{Range:'bytes=1-3'}});
 assert.equal(range.status,206);
 assert.equal(await range.text(),'bcd');
 assert.equal(range.headers.get('content-range'),'bytes 1-3/6');
 assert.equal(queries.length,1);
 assert.ok(queries[0].includes('owner=?'));
 assert.equal((await request('bob','first')).status,404);
 assert.equal((await request('alice','second',upload)).status,201);
 assert.equal(await (await request('alice','second')).text(),'abcdef');
 const snapshot=join(root,'backup');
 assert.equal((await backupStorage(env,snapshot)).files,2);
 const restored=await restoreStorage(snapshot,{dataDir:join(root,'restored'),mediaRoot:join(root,'restored-media')});
 assert.equal(restored.files,2);
 const key=db.raw.prepare("SELECT object_key FROM assets WHERE id='second'").get().object_key;
 assert.equal(await (await new FileBucket(join(root,'restored-media'),restored.storageId).get(key)).text(),'abcdef');
 await writeSetting(directory,'drive-auth.json',{...credentials,folderId:'otheraccount'});
 await assert.rejects(mediaBucket(directory,config,mock.fetch),/不一致/);
});

test('one thousand songs resolve only the selected draft and evict old synthesized audio',()=>{
 const drafts=Array.from({length:1000},(_,i)=>({id:String(i),trashed:i===2}));
 const ids=drafts.map(d=>d.id);
 let calls=0;
 const queue=albumQueue(ids,[{id:'0',title:'seed'}],drafts,d=>{calls++;return d;});
 assert.equal(queue.ids.length,999);
 assert.equal(queue.resolve('0').title,'seed');
 assert.equal(queue.resolve('2'),undefined);
 assert.equal(queue.resolve('999'),drafts.at(-1));
 assert.equal(calls,1);
 const cache=audioCache(2,6);
 cache.put('a',new Blob(['abc']),1);cache.put('b',new Blob(['abc']),1);
 cache.put('c',new Blob(['c']),1);
 assert.equal(cache.get('a'),undefined);
 assert.ok(cache.get('b'));
 cache.put('d',new Blob(['123456']),2);
 assert.equal(cache.get('b'),undefined);assert.equal(cache.get('c'),undefined);
 cache.clear();assert.equal(cache.get('d'),undefined);
});
