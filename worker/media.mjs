// Static Assets can return a full response for Range. Only small bundled previews
// take this path. User media always streams via the authenticated Drive adapter.
export async function preview(request,assets){
 const result=await assets.fetch(request);
 if(result.status!==200)return result;
 const headers=new Headers(result.headers);
 headers.set('Accept-Ranges','bytes');
 const range=request.headers.get('range');
 if(request.method!=='GET'||!range||request.headers.has('if-range')){
  return new Response(result.body,{headers});
 }
 const match=/^bytes=(\d*)-(\d*)$/.exec(range);
 const bytes=await result.arrayBuffer(),total=bytes.byteLength;
 const start=match?.[1]?Number(match[1]):Math.max(0,total-Number(match?.[2]));
 const end=match?.[1]&&match[2]?Math.min(total-1,Number(match[2])):total-1;
 if(!match||!Number.isSafeInteger(start)||start>end||start>=total){
  return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+total}});
 }
 headers.set('Content-Range','bytes '+start+'-'+end+'/'+total);
 headers.set('Content-Length',String(end-start+1));
 return new Response(new Uint8Array(bytes,start,end-start+1),{status:206,headers});
}
