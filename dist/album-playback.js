// Keep the original queue order, but expand only the track about to play.
// Published tracks take precedence over uploads and drafts with duplicate IDs.
export function albumQueue(ids,tracks,drafts,expand) {
 const byId=new Map(),raw=new Map();
 for(const track of tracks)if(!byId.has(track.id))byId.set(track.id,track);
 for(const draft of drafts)if(!draft.trashed&&!raw.has(draft.id))raw.set(draft.id,draft);
 const available=ids.filter(id=>byId.has(id)||raw.has(id));
 return {ids:available,resolve(id){
  return byId.get(id)??(raw.has(id)?expand(raw.get(id)):undefined);
 }};
}

export function audioCache(limit=3,byteLimit=32*1024*1024) {
 const entries=new Map();
 let bytes=0;
 function remove(id){
  const entry=entries.get(id);
  if(!entry)return;
  URL.revokeObjectURL(entry.url);
  bytes-=entry.bytes;
  entries.delete(id);
 }
 return {
  get:id=>entries.get(id),
  put(id,blob,duration){
   remove(id);
   while(entries.size&&(entries.size>=limit||bytes+blob.size>byteLimit))remove(entries.keys().next().value);
   const entry={url:URL.createObjectURL(blob),duration,bytes:blob.size};
   entries.set(id,entry);bytes+=blob.size;
   return entry;
  },
  clear(){for(const id of entries.keys())remove(id);}
 };
}
