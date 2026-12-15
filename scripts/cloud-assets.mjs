import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {validEmail} from '../server/auth.mjs';

// Work on the publication directory only. Personal details never enter source files.
export function prepareAssets(root,{SANZO_CONTACT:email,SANZO_VERIFICATION:verification}) {
 if(!validEmail(email)||!/^[\w.+-]+@[\w.-]+$/.test(email)||!/^[A-Za-z0-9_-]{10,200}$/.test(verification||''))throw Error('Set SANZO_CONTACT and SANZO_VERIFICATION in the release environment');
 const pages=['privacy/index.html','terms/index.html','index.html'].map(name=>{
  const path=join(root,name),html=readFileSync(path,'utf8');
  if(name==='index.html'){
   if(!html.includes('</head>')||html.includes('google-site-verification'))throw Error('Use a fresh site build');
   return [path,html.replace('</head>','<meta name="google-site-verification" content="'+verification+'"></head>')];
  }
  const changed=html.replace(/<span data-site-contact>[^<]*<\/span>/,'<a href="mailto:'+email+'">'+email+'</a>');
  if(changed===html)throw Error('Missing contact placeholder in '+name);
  return [path,changed];
 });
 for(const [path,html] of pages)writeFileSync(path,html);
 copyFileSync(new URL('../worker/static-headers',import.meta.url),join(root,'_headers'));
}
if(import.meta.main)prepareAssets('dist/client',process.env);
