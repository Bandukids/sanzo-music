import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';

const api='https://www.googleapis.com/drive/v3/files';
const upload='https://www.googleapis.com/upload/drive/v3/files';
const tokenURL='https://oauth2.googleapis.com/token';
const maxSize=100*1024*1024;
const fields='id,size,sha256Checksum,mimeType,shared,trashed,parents,appProperties';
const validId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{5,200}$/.test(id);
const offline=()=>Object.assign(Error('Google Drive 媒体库不可用，请检查网络、授权和文件夹权限。'),{code:'STORAGE_OFFLINE',status:503});
const digest=key=>createHash('sha256').update(key).digest('hex');
const folderType='application/vnd.google-apps.folder';

export async function exchangeToken(values,fetchImpl=fetch) {
 const response=await fetchImpl(tokenURL,{method:'POST',body:new URLSearchParams(values),signal:AbortSignal.timeout(20000),redirect:'error'});
 if(!response.ok)throw Error('Google 授权无效或已过期，请重新连接。');
 const data=await response.json();
 if(!data.access_token)throw offline();
 return data;
}

export class DriveBucket {
 #credentials;
 #token;
 #refresh;
 #checkedUntil=0;
 #checking;
 #pending=new Map();
 constructor(credentials,fetchImpl=fetch) {
  if(!validId(credentials.folderId)||!credentials.refresh_token||!credentials.client_id||!credentials.client_secret)throw offline();
  this.#credentials=credentials;
  this.marker=credentials.folderId;
  this.fetch=fetchImpl;
  this.backend='google-drive';
 }

 static async create(credentials,fetchImpl=fetch) {
  const temp=new DriveBucket({...credentials,folderId:'setup'},fetchImpl);
  const response=await temp.#request(api+'?fields=id,shared',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({name:'SANZO Music · 私有媒体库',mimeType:folderType,appProperties:{sanzoMedia:'v1'}})});
  const folder=await response.json();
  if(folder.shared||!validId(folder.id))throw offline();
  return folder.id;
 }

 async #access() {
  if(this.#token?.until>Date.now())return this.#token.value;
  if(!this.#refresh){
   const {client_id,client_secret,refresh_token}=this.#credentials;
   this.#refresh=exchangeToken({client_id,client_secret,refresh_token,grant_type:'refresh_token'},this.fetch).then(data=>{
    this.#token={value:data.access_token,until:Date.now()+Math.max(0,data.expires_in-60)*1000};
    return data.access_token;
   }).finally(()=>{this.#refresh=null;});
  }
  return this.#refresh;
 }

 async #request(url,options={},timeout=20000) {
  try{
   const token=await this.#access();
   const response=await this.fetch(url,{...options,headers:{...options.headers,Authorization:'Bearer '+token},
    signal:AbortSignal.timeout(timeout),redirect:'error'});
   if(response.status===401)this.#token=null;
   if(!response.ok){await response.body?.cancel();throw offline();}
   return response;
  }catch{throw offline();}
 }

 async check(force=false) {
  if(!force&&Date.now()<this.#checkedUntil)return true;
  if(!this.#checking)this.#checking=(async()=>{
   const response=await this.#request(api+'/'+this.marker+'?fields=id,mimeType,trashed,shared,appProperties,capabilities(canAddChildren)');
   const data=await response.json();
   if(data.id!==this.marker||data.mimeType!==folderType||data.trashed||data.shared||!data.capabilities?.canAddChildren||
      data.appProperties?.sanzoMedia!=='v1')throw offline();
   this.#checkedUntil=Date.now()+15000;
   return true;
  })().finally(()=>{this.#checking=null;});
  return this.#checking;
 }

 #info(key,file) {
  if(!validId(file.id)||file.trashed||file.shared||!file.parents?.includes(this.marker)||file.appProperties?.sanzoKey!==digest(key)||
     !Number.isSafeInteger(Number(file.size))||Number(file.size)<1||Number(file.size)>maxSize||!/^[0-9a-f]{64}$/.test(file.sha256Checksum))throw offline();
  return {key,id:file.id,size:Number(file.size),etag:file.sha256Checksum,httpEtag:'"'+file.sha256Checksum+'"',httpMetadata:{contentType:file.mimeType}};
 }

 async head(key) {
  if(!this.#pending.has(key)){
   const job=(async()=>{
    await this.check();
    const q="'"+this.marker+"' in parents and trashed = false and appProperties has { key='sanzoKey' and value='"+digest(key)+"' }";
    const params=new URLSearchParams({q,pageSize:'2',spaces:'drive',fields:'nextPageToken,incompleteSearch,files('+fields+')'});
    const data=await (await this.#request(api+'?'+params)).json();
    if(data.incompleteSearch||data.nextPageToken||!Array.isArray(data.files)||data.files.length>1)throw offline();
    return data.files.length?this.#info(key,data.files[0]):null;
   })().finally(()=>this.#pending.delete(key));
   this.#pending.set(key,job);
  }
  return this.#pending.get(key);
 }

 async get(key,{range}={}) {
  const info=await this.head(key);
  if(!info)return null;
  const offset=range?.offset??0,length=range?.length??info.size;
  if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<1||offset+length>info.size)throw Error('Invalid object range');
  const span=offset+'-'+(offset+length-1);
  const response=await this.#request(api+'/'+info.id+'?alt=media',{headers:range?{Range:'bytes='+span}:{}},600000);
  if(response.status!==(range?206:200)||(range&&response.headers.get('content-range')!=='bytes '+span+'/'+info.size)||
    (response.headers.has('content-length')&&Number(response.headers.get('content-length'))!==length)||!response.body){
   await response.body?.cancel();throw offline();
  }
  return {...info,body:response.body,arrayBuffer:()=>response.arrayBuffer(),text:()=>response.text(),json:()=>response.json(),...(range?{range}:{})};
 }

 async put(key,payload,{httpMetadata={},size,name}={}) {
  const stream=payload instanceof ReadableStream;
  const source=stream?Readable.fromWeb(payload):[Buffer.from(payload)];
  const length=stream?size:source[0].length;
  if(!Number.isSafeInteger(length)||length<1||length>maxSize)throw Error('Invalid media size');
  if(await this.head(key))throw Error('媒体对象已存在。');
  const mimeType=httpMetadata.contentType||'application/octet-stream';
  const hash=digest(key);
  const init=await this.#request(upload+'?uploadType=resumable&fields='+encodeURIComponent(fields),{
   method:'POST',headers:{'Content-Type':'application/json','X-Upload-Content-Type':mimeType,'X-Upload-Content-Length':String(length)},
   body:JSON.stringify({name:name||hash,parents:[this.marker],mimeType,appProperties:{sanzoKey:hash}})
  });
  const location=new URL(init.headers.get('location'));
  if(location.origin!=='https://www.googleapis.com'||!location.pathname.startsWith('/upload/drive/'))throw offline();
  // A single streaming PUT keeps large uploads off disk. Never replay an
  // ambiguous write: the normal upload repair path reconciles its object key.
  let total=0;
  const checksum=createHash('sha256');
  async function* chunks(){
   for await(const chunk of source){
    total+=chunk.length;
    if(total>length)throw Error('Media size mismatch');
    checksum.update(chunk);
    yield chunk;
   }
   if(total!==length)throw Error('Media size mismatch');
  }
  const result=await this.#request(location.href,{method:'PUT',headers:{'Content-Length':String(length),'Content-Type':mimeType},
   body:Readable.from(chunks()),duplex:'half'},600000);
  const info=this.#info(key,await result.json());
  if(info.size!==total||total!==length||info.etag!==checksum.digest('hex'))throw Error('Google Drive 文件校验失败。');
  return info;
 }

 async delete(key) {
  const object=await this.head(key);
  if(!object)return;
  const result=await this.#request(api+'/'+object.id+'?fields=trashed',{method:'PATCH',headers:{'Content-Type':'application/json'},body:'{"trashed":true}'});
  if(!(await result.json()).trashed)throw offline();
 }
}
