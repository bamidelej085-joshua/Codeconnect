import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { chromium } from 'playwright';
const root = resolve('site');
const fixture = { data: { tourDone:true, profile:{name:'Editor test'}, projects:[{id:'fixture-project',name:'Monaco smoke fixture',created:Date.now(),modified:Date.now(),files:[{id:'fixture-html',name:'index.html',content:'<h1>Real Monaco</h1>',vis:'private',modified:Date.now()},{id:'fixture-js',name:'script.js',content:'const answer = 42;',vis:'private',modified:Date.now()}],versions:[],chat:[],thumb:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='}]},prefs:{editor:{mode:'full',autoSave:false}},blobs:{} };
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.ttf':'font/ttf','.png':'image/png','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path.startsWith('/api/')){
    res.setHeader('Content-Type','application/json');
    const body=path==='/api/me'?{user:'fixture'}:path==='/api/data'?{data:fixture,version:1}:path==='/api/health'?{ok:true}:{ok:true,items:[],messages:[],inbox:[],version:1};
    return res.end(JSON.stringify(body));
  }
  const file=resolve(root,'.'+(path==='/'?'/index.html':path));
  if(!file.startsWith(root+sep)){res.writeHead(403);return res.end();}
  try{const data=await readFile(file);res.setHeader('Content-Type',mime[extname(file)]||'application/octet-stream');res.end(data);}catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
let browser;
try{
  browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  for(const viewport of [{width:390,height:844},{width:1360,height:900}]){
    const page=await browser.newPage({viewport,serviceWorkers:'block'});
    await page.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
    await page.addInitScript(()=>localStorage.setItem('cc.token','isolated-test-token'));
    await page.goto(origin);
    await page.getByRole('article',{name:'Open Monaco smoke fixture'}).click({timeout:20000});
    await page.waitForFunction(()=>document.querySelector('#editorEngine')?.textContent==='MONACO',{timeout:30000});
    const actual=await page.evaluate(()=>({models:monaco.editor.getModels().map(m=>({value:m.getValue(),lang:m.getLanguageId()})),width:document.querySelector('#monacoHost').getBoundingClientRect().width,visible:!!document.querySelector('#monacoHost .monaco-editor'),legacy:!document.querySelector('#editor').classList.contains('hidden')}));
    assert.equal(actual.visible,true);assert.equal(actual.legacy,false);assert.deepEqual(actual.models,[{value:'<h1>Real Monaco</h1>',lang:'html'}]);
    if(viewport.width===390) assert.ok(actual.width>=viewport.width-20,`mobile editor only ${actual.width}px`);
    await page.locator('#monacoHost .view-lines').click(); await page.keyboard.press('End'); await page.keyboard.type('<!-- verified -->');
    await page.waitForFunction(()=>monaco.editor.getModels()[0].getValue().includes('<!-- verified -->'));
    await page.close();console.log(`Real Monaco mounted, typed and checked at ${viewport.width}px (isolated account fixture).`);
  }
}finally{if(browser)await browser.close();server.close();}
