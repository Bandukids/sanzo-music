import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openSite} from './site.mjs';

test('public brand and data disclosures work without signing in or running scripts',async t=>{
  const {origin,openContext}=await openSite(t);
  for(const width of [360,1280]){
    const context=await openContext({javaScriptEnabled:false,viewport:{width,height:820}});
    try{
      const page=await context.newPage();
      page.setDefaultTimeout(5000);
      for(const entry of ['/','/login/']){
        const response=await page.goto(origin+entry);
        assert.equal(response.status(),200);
        for(const [name,path] of [['隐私政策','/privacy/'],['服务条款','/terms/']]){
          const link=page.getByRole('link',{name,exact:true});
          assert.equal(await link.getAttribute('href'),path);
          assert.ok(await link.isVisible());
        }
      }
      await page.goto(origin+'/');
      assert.match(await page.locator('.site-footer').innerText(),/SANZO Music[\s\S]+Google Drive/);
      await page.getByRole('link',{name:'隐私政策',exact:true}).click();
      for(const path of ['/privacy/','/terms/']){
        assert.equal(page.url(),origin+path);
        assert.ok(await page.locator('h1').isVisible());
        assert.ok(await page.locator('[data-site-contact]').isVisible());
        assert.equal(await page.locator('html').evaluate(e=>e.scrollWidth<=e.clientWidth),true);
        const hrefs=await page.locator('.contents a').evaluateAll(links=>links.map(a=>a.hash));
        assert.ok(hrefs.length>=4);
        for(const hash of hrefs)assert.equal(await page.locator(hash).count(),1);
        if(path==='/privacy/'){
          assert.match(await page.locator('#drive').innerText(),/drive\.file/);
          await page.getByRole('link',{name:'服务条款',exact:true}).click();
        }
      }
      await page.getByRole('link',{name:'返回首页',exact:true}).click();
      assert.equal(page.url(),origin+'/');
    }finally{await context.close();}
  }
});
