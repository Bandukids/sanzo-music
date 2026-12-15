import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareAssets} from '../scripts/cloud-assets.mjs';
import {fileURLToPath} from 'node:url';
import {createInvite,handleAuth} from '../server/auth.mjs';
import {SQLiteDB} from '../server/sqlite.mjs';
import {snapshot} from '../scripts/cloud-snapshot.mjs';
import {currentSchema} from '../worker/schema-tools.mjs';
import schema from '../worker/schema.json' with {type:'json'};

const config=JSON.parse(readFileSync(new URL('../wrangler.site.jsonc',import.meta.url)));
const origin='https://sanzo.test',email='admin@example.test',password='test-only-sanzo-12345';
const login=(data={email,password})=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
async function seed(){
 const raw=new DatabaseSync(':memory:');
 const DB=Object.assign(Object.create(SQLiteDB.prototype),{raw,selfHosted:true});
 try{
  for(const statement of schema)raw.exec(statement);
  assert.throws(()=>snapshot(raw),/administrator/);
  const invite=await createInvite(DB,email,{role:'admin'});
  const request=new Request(origin+'/api/auth/accept',login({token:invite.token,password}));
  assert.equal((await handleAuth(request,{DB},null)).status,200);
  const data=snapshot(raw);
  raw.exec('DELETE FROM auth_sessions');
  assert.equal(snapshot(raw),data);
  return data;
 }finally{raw.close();}
}

function drive(){
 let file,body;
 return async request=>{
  const url=new URL(request.url);
  if(url.hostname==='oauth2.googleapis.com'){await request.text();return Response.json({access_token:'temporary',expires_in:3600});}
  assert.equal(url.origin,'https://www.googleapis.com');
  assert.equal(request.headers.get('authorization'),'Bearer temporary');
  if(url.pathname.endsWith('/folder123'))return Response.json({id:'folder123',mimeType:'application/vnd.google-apps.folder',appProperties:{sanzoMedia:'v1'},capabilities:{canAddChildren:true}});
  if(url.pathname.startsWith('/upload/')){
   if(request.method==='POST'){
    file=await request.json();
    return new Response(null,{headers:{Location:'https://www.googleapis.com/upload/drive/v3/files?upload_id=123'}});
   }
   body=Buffer.from(await request.arrayBuffer());
   assert.equal(request.headers.get('Content-Length'),String(body.length));
   Object.assign(file,{id:'media123',size:String(body.length),sha256Checksum:createHash('sha256').update(body).digest('hex')});
   return Response.json(file);
  }
  if(url.pathname.endsWith('/files'))return Response.json({files:body?[file]:[]});
  assert.equal(request.headers.get('range'),'bytes=1-3');
  return new Response(body.subarray(1,4),{status:206,headers:{'Content-Range':'bytes 1-3/'+body.length}});
 };
}
async function options(){
 const result=await build({entryPoints:[fileURLToPath(new URL('../worker/cloud.mjs',import.meta.url))],platform:'neutral',target:'es2022',external:['node:*','cloudflare:*'],format:'esm',bundle:true,write:false});
 return {modules:true,script:result.outputFiles[0].text,compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,
  bindings:{...config.vars,PUBLIC_ORIGIN:origin,SANZO_BOOTSTRAP:await seed(),SANZO_DRIVE_AUTH:JSON.stringify({folderId:'folder123',client_id:'test',client_secret:'test',refresh_token:'test'})},
  durableObjects:{SITE:{className:'SanzoSite',useSQLite:true}},outboundService:drive(),
  serviceBindings:{ASSETS:()=>new Response('static')}};
}

test('Cloud schema mirrors Node migrations',async()=>assert.deepEqual(await currentSchema(),schema));
test('Cloud site imports once, uses real sessions, enforces roles and proxies Drive ranges',async t=>{
 const opts=await options(),worker=new Miniflare(opts);
 t.after(()=>worker.dispose());
 const call=(path,init={})=>worker.dispatchFetch(origin+path,{redirect:'manual',...init});
 assert.equal((await worker.dispatchFetch('https://other.test/api/auth/options')).status,421);
 const sample=await call('/voices/warm.mp3',{headers:{Range:'bytes=1-3'}});
 assert.equal(sample.status,206);
 assert.equal(sample.headers.get('content-range'),'bytes 1-3/6');
 assert.equal(await sample.text(),'tat');
 assert.equal(await (await call('/assets/hero-film.mp4',{headers:{Range:'bytes=-2'}})).text(),'ic');
 assert.equal((await call('/voices/warm.mp3',{headers:{Range:'bytes=8-'}})).status,416);
 assert.deepEqual(await (await call('/healthz')).json(),{ok:true,host:'cloudflare'});
 assert.equal((await call('/api/account',{headers:{'oai-authenticated-user-id':'fake'}})).status,401);
 assert.equal((await call('/admin/')).status,302);
 assert.equal((await call('/api/admin/users')).status,403);
 assert.equal((await call('/api/auth/register',login())).status,403);
 assert.equal((await call('/api/auth/login',{...login(),headers:{...login().headers,Origin:'https://other.test'}})).status,403);
 const response=await call('/api/auth/login',login());
 assert.equal(response.status,200);
 const cookie=response.headers.get('set-cookie').split(';')[0];
 const admin=(path,init={})=>call(path,{...init,headers:{cookie,...init.headers}});
 assert.equal((await admin('/admin/')).status,200);
 assert.equal((await admin('/api/admin/users')).status,200);
 const report=await (await admin('/api/admin/operations/overview')).json();
 assert.equal(report.health?.database.status,'ok',JSON.stringify(report.error));
 assert.equal(report.health.nas.status,'ok');
 assert.equal((await admin('/api/account')).status,200);
 const invite=await (await admin('/api/admin/invites',login({email:'guest@example.test'}))).json();
 const account=await call('/api/auth/accept',login({token:invite.url.split('invite=')[1],password}));
 assert.equal(account.status,200);
 assert.equal((await call('/admin/',{headers:{cookie:account.headers.get('set-cookie').split(';')[0]}})).status,403);
 assert.equal((await call('/api/auth/accept',login({token:invite.url.split('invite=')[1],password}))).status,410);
 const bytes=Buffer.from('abcde');
 const upload=await admin('/api/assets/test1',{method:'PUT',headers:{'x-asset-kind':'upload-music','x-file-name':'test.mp3','Content-Length':String(bytes.length)},body:bytes});
 assert.equal(upload.status,201,await upload.text());
 const partial=await admin('/api/assets/test1',{headers:{Range:'bytes=1-3'}});
 assert.equal(partial.status,206);
 assert.equal(await partial.text(),'bcd');
 delete opts.bindings.SANZO_BOOTSTRAP;
 await worker.setOptions(opts);
 assert.equal((await admin('/api/auth/session')).status,200);
 assert.equal((await admin('/api/auth/logout',login())).status,200);
 assert.equal((await admin('/api/auth/session')).status,401);
});

test('Publication prepares branded pages only in the target directory',t=>{
 const temp=mkdtempSync(join(tmpdir(),'sanzo-public-'));
 t.after(()=>rmSync(temp,{recursive:true,force:true}));
 for(const page of ['privacy','terms']){
  mkdirSync(join(temp,page));
  writeFileSync(join(temp,page,'index.html'),readFileSync(new URL('../dist/'+page+'/index.html',import.meta.url)));
 }
 writeFileSync(join(temp,'index.html'),'<head></head>');
 assert.throws(()=>prepareAssets(temp,{}),/SANZO_CONTACT/);
 prepareAssets(temp,{SANZO_CONTACT:email,SANZO_VERIFICATION:'only-a-test-token'});
 for(const page of ['privacy','terms'])assert.ok(readFileSync(join(temp,page,'index.html'),'utf8').includes('mailto:'+email));
 assert.ok(readFileSync(join(temp,'index.html'),'utf8').includes('google-site-verification'));
 assert.ok(readFileSync(join(temp,'_headers'),'utf8').includes('nosniff'));
});

test('Cloud personal bridge keeps login scope, claims once and writes an MP3 to Drive',async t=>{
 const opts=await options(),driveRequest=opts.outboundService;
 Object.assign(opts.bindings,{RUNNINGHUB_CN_API_KEY:'test-cn',DEEPSEEK_API_KEY:'test-ds'});
 opts.outboundService=async request=>{
   if(new URL(request.url).hostname==='api.deepseek.com'){
     await request.text();
     return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({duration:60,bpm:100})}}]});
   }
   return driveRequest(request);
 };
 const worker=new Miniflare(opts);
 t.after(()=>worker.dispose());
 const session=await worker.dispatchFetch(origin+'/api/auth/login',login());
 const cookie=session.headers.get('set-cookie').split(';')[0];
 await session.text();
 const send=async (path,data)=>{
   const init=login(data);
   const res=await worker.dispatchFetch(origin+'/api/'+path,{...init,headers:{...init.headers,cookie,'x-sanzo-bridge':'b'.repeat(32)}});
   const value=await res.json();
   assert.ok(res.ok,JSON.stringify(value.error));return value;
 };
 const poll=()=>send('colab/poll',{state:'ready',models:['yue2']});
 await poll();
 const {job}=await send('generations',{title:'蓝色海岸',model:'yue2',styles:'piano',lyrics:'听见海',requestKey:'cloud-test-studio-01'});
 assert.equal(job.status,'queued');
 assert.equal((await poll()).job.id,job.id);
 assert.equal((await poll()).job,undefined);
 await send('colab/report',{state:'accepted',id:job.id,remote:'job-local'});
 assert.equal((await poll()).active.remote,'job-local');
 const upload=()=>worker.dispatchFetch(origin+'/api/colab/'+job.id+'/audio',{method:'POST',
   headers:{'Content-Type':'audio/mpeg',cookie,'x-sanzo-bridge':'b'.repeat(32)},body:new Uint8Array([73,68,51,1,2,3,4])});
 assert.equal((await (await upload()).json()).saved,true);
 assert.equal((await (await upload()).json()).saved,true);
 const res=await worker.dispatchFetch(origin+'/api/generations/'+job.id,{headers:{cookie}});
 assert.equal((await res.json()).job.status,'succeeded');
});
