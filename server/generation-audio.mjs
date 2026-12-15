export const MAX_AUDIO=32*1024*1024;

export async function readAudio(response,format='mp3') {
 if(!response.ok||!response.body)throw new Error('音频保存暂未完成，请稍后重试同步。');
 if(Number(response.headers.get('content-length'))>MAX_AUDIO)throw new Error('音频结果超过 32 MB 保存上限。');
 const reader=response.body.getReader(),chunks=[];let size=0;
 while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_AUDIO){await reader.cancel();throw new Error('音频结果超过 32 MB 保存上限。');}chunks.push(value);}
 if(size<3)throw new Error('生成结果为空音频。');
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 const mp3=bytes[0]===0x49&&bytes[1]===0x44&&bytes[2]===0x33||bytes[0]===0xff&&(bytes[1]&0xe0)===0xe0;
 const flac=bytes[0]===0x66&&bytes[1]===0x4c&&bytes[2]===0x61&&bytes[3]===0x43;
 if(format==='flac'?!flac:!mp3)throw new Error('此工作流返回的结果不是可识别的 '+format.toUpperCase()+'。');
 return bytes;
}

// Both providers use the same quota, durable asset ID and interrupted-upload recovery.
export async function saveAudio({env,store,sql,row,input,format,load}) {
 const mime=format==='flac'?'audio/flac':'audio/mpeg';
 const id='music-'+row.id,objectKey=`users/${row.owner}/${id}`;
 if(!await store.asset(row.owner,id)){
  // Recover an interrupted upload before reserving bytes again.
  const stale=await sql("SELECT * FROM assets WHERE owner=? AND id=? AND status='uploading'",row.owner,id).first();
  if(stale){await env.BUCKET.delete(stale.object_key);await store.cancelAsset(row.owner,id);await store.release(row.owner,stale.bytes);}
  const bytes=await load();
  if(!await store.reserve(row.owner,bytes.length))throw new Error('云端空间不足，歌曲已生成，请释放空间后重试同步。');
  try{
   await store.startAsset(row.owner,id,objectKey,input.title+'.'+format,mime,bytes.length,input.type==='speech'?'speech':'music');
   await env.BUCKET.put(objectKey,bytes,{httpMetadata:{contentType:mime}});
   await store.finishAsset(row.owner,id);
  }catch(error){await env.BUCKET.delete(objectKey);await store.cancelAsset(row.owner,id);await store.release(row.owner,bytes.length);throw error;}
 }
 return id;
}
