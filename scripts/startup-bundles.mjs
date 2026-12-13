import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {basename,join,resolve} from 'node:path';

// Bundle only the production landing page and editor. Other pages still use
// the versioned modules directly. Keep separate entry points so the editor's
// top-level await never blocks the sidebar or theme controls.
export async function bundleStartupPages(source, client, {demos=false}={}) {
  const outdir = join(client,'_startup');
  await mkdir(outdir,{recursive:true});
  const pages = await Promise.all(['index.html','create/index.html'].map(async name => ({
    path:join(client,name), html:await readFile(join(client,name),'utf8')
  })));
  const scripts = /<script type="module" src="\/([\w-]+\.js)\?v=[\da-f]+"><\/script>/g;
  const sheets = /<link rel="stylesheet" href="\/([\w-]+\.css)\?v=[\da-f]+">/g;
  for (const {path,html} of pages) {
    const entries = Array.from(html.matchAll(scripts), m => m[1]);
    const styles = Array.from(html.matchAll(sheets), m => m[1]);
    if (!styles.length || !entries.length) throw Error('Missing startup assets for '+path);
    const urls = await bundleScripts(source,outdir,entries,demos);
    // Account controls append their stylesheet last in development. Preserve
    // that order without another blocking stylesheet discovered by JavaScript.
    const file = await bundleStyles(client,outdir,[...styles,'account.css']);
    let inserted = false;
    const bundled = html.replace(sheets, () => {
      if (inserted) return '';
      inserted = true;
      return '<link rel="stylesheet" href="/_startup/'+file+'" data-account-styles>';
    }).replace(scripts, (_, name) => {
      if (!urls.has(name)) throw Error('Missing entry '+name);
      return '<script type="module" src="'+urls.get(name)+'"></script>';
    });
    await writeFile(path,bundled);
  }
}

async function bundleScripts(source,outdir,entries,demos) {
  const {metafile} = await build({
    absWorkingDir:source, entryPoints:[...entries], outdir, entryNames:'[name]-[hash]',
    bundle:true, splitting:true, format:'esm', target:'es2022', minify:true,
    legalComments:'eof', metafile:true,
    plugins:[{name:'site-root',setup(b) {
      if(demos)b.onResolve({filter:/^\.?\/community-audio\.js$/},()=>({path:resolve(outdir,'..','community-audio.js')}));
      b.onResolve({filter:/^\/[\w-]+\.js$/}, ({path}) => ({path:resolve(source,'.'+path)}));
    }}]
  });
  const urls = new Map();
  for (const [path,output] of Object.entries(metafile.outputs)) {
    if (output.entryPoint) urls.set(output.entryPoint,'/_startup/'+basename(path));
  }
  return urls;
}

async function bundleStyles(client,outdir,files) {
  const styles = await Promise.all(files.map(name => readFile(join(client,name),'utf8')));
  // Only root stylesheets are combined. Fail the build if moving them to
  // the bundle directory would break an asset reference or a late import.
  for (const [i,css] of styles.entries()) {
    if (i && /@import\b/.test(css)) throw Error('Late @import in '+files[i]);
    for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
      if (!/^(?:\/|data:|https?:|#)/i.test(match[1]??match[2]??match[3])) throw Error('Relative URL in '+files[i]);
    }
  }
  const css = styles.join('\n');
  const file = 'style-'+createHash('sha256').update(css).digest('hex').slice(0,16)+'.css';
  await writeFile(join(outdir,file),css);
  return file;
}
