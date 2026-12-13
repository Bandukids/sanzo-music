import { api, cloudSyncStatuses, exportPending, retryCloudState } from '/cloud-state.js';
import {loginURL} from './auth-routing.js';
export function downloadJSON(data,name) {const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export function initAccountControls() {
 if(document.querySelector('[data-account-entry]'))return;
 if(!document.querySelector('link[data-account-styles]')){
  const css=document.createElement('link');css.rel='stylesheet';css.href='/account.css';document.head.append(css);
 }
 const entry=document.createElement('a');entry.href='/account/';entry.className='account-entry';entry.dataset.accountEntry='';entry.setAttribute('aria-label','我的账号');
 if(location.pathname==='/account/')entry.setAttribute('aria-current','page');
 const avatar=document.createElement('span');avatar.className='account-avatar';avatar.textContent='S';
 const copy=document.createElement('span');copy.className='account-copy';const name=document.createElement('strong');name.textContent='我的账号';const state=document.createElement('small');state.textContent='连接云端…';copy.append(name,state);entry.append(avatar,copy);
 const target=document.querySelector('.sidebar-footer')||document.querySelector('.site-header');target?.prepend(entry);
 const warning=document.createElement('aside');warning.className='cloud-warning';warning.hidden=true;warning.setAttribute('role','status');
 const message=document.createElement('span');const retry=document.createElement('button');const backup=document.createElement('button');backup.textContent='导出未保存内容';warning.append(message,retry,backup);document.body.append(warning);
 backup.addEventListener('click',()=>downloadJSON(exportPending(),'sanzo-unsaved.json'));
 const sync=new Map();
 let guest=false,retrying=false,profileMessage='连接云端…';
 retry.addEventListener('click',async()=>{
  if(retrying)return;
  const failed=[...sync].filter(([,detail])=>detail.status==='error');
  retrying=true;render();
  try{await Promise.allSettled(failed.map(([key])=>key==='account'?loadAccount():retryCloudState(key)));}
  finally{retrying=false;render();}
 });
 function updateLoginLink(){if(guest)entry.href=loginURL(location.pathname+location.search+location.hash);}
 window.addEventListener('hashchange',updateLoginLink);
 window.addEventListener('sanzo-view-change',updateLoginLink);
 entry.addEventListener('click',event=>{
  if(!guest)return;
  updateLoginLink();
  if(!event.defaultPrevented&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){
   const ready=window.dispatchEvent(new CustomEvent('sanzo-before-sign-in',{cancelable:true,detail:{source:'account'}}));
   if(!ready)event.preventDefault();
  }
 });
 function render(){
  const errors=[...sync.values()].filter(s=>s.status==='error');
  const failed=errors.find(s=>s.operation==='save')||errors[0];
  const pending=[...sync.values()].some(s=>s.status==='pending'||s.status==='saving');
  warning.hidden=!failed;message.textContent=failed?.message||'';
  backup.hidden=!failed||!Object.keys(exportPending()).length;
  retry.disabled=retrying;
  retry.textContent=retrying?'正在重试…':errors.length>1?'重试失败的操作':failed?.operation==='save'?'重试保存':'重新加载';
  if(guest){
   name.textContent='登录 / 注册';avatar.textContent='S';state.textContent='访客浏览';
   updateLoginLink();entry.setAttribute('aria-label','登录或注册');entry.dataset.sync='guest';return;
  }
  if(failed)state.textContent=failed.operation==='save'?'尚未保存':'加载失败';
  else state.textContent=pending?'正在保存…':sync.size?'已保存到云端':profileMessage;
  entry.dataset.sync=failed?'error':pending?'saving':'saved';
 }
 function updateStatus(detail){
  if(detail.status==='guest'){guest=true;sync.delete(detail.namespace);}
  else sync.set(detail.namespace,detail);
 }
 for(const detail of cloudSyncStatuses())updateStatus(detail);
 render();
 window.addEventListener('sanzo-sync',({detail})=>{
  updateStatus(detail);
  render();
 });
 async function loadAccount(){
  try{
   const result=await api('/api/account');
   sync.delete('account');guest=false;entry.href='/account/';entry.setAttribute('aria-label','我的账号');
   name.textContent=result.profile.name;avatar.textContent=result.profile.name.slice(0,1).toUpperCase();entry.title=result.profile.email;
   profileMessage=result.local?'本地开发账号':'我的云端资料';
  }catch(error){
   if(error.status===401){guest=true;sync.delete('account');}
   else sync.set('account',{status:'error',operation:'read',message:error.message});
  }
  render();
 }
 void loadAccount();
}
