import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
const adb=(...a)=>execFileSync('adb',a,{encoding:'utf8'}).trim();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let pid='', browser;
for(let i=0;i<40;i++){pid=adb('shell','pidof','app.codeconnect.mobile.preview');if(pid)break;await delay(500);}
assert.ok(pid,'Android process missing');
for(let i=0;i<40;i++){if(adb('shell','cat','/proc/net/unix').includes('webview_devtools_remote_'+pid))break;await delay(500);}
adb('forward','tcp:9222','localabstract:webview_devtools_remote_'+pid);
for(let i=0;i<20;i++){try{browser=await chromium.connectOverCDP('http://127.0.0.1:9222',{timeout:3000});break;}catch{await delay(500);}}
assert.ok(browser,'Debug Android WebView CDP unavailable');
try{
const page=browser.contexts()[0].pages()[0];assert.ok(page,'No app WebView target');
const origin='https://codeconnect13.lovable.app';
const fixture={data:{tourDone:true,profile:{name:'Editor test'},projects:[{id:'fixture-project',name:'Monaco smoke fixture',created:Date.now(),modified:Date.now(),files:[{id:'fixture-html',name:'index.html',content:'<h1>Real Monaco</h1>',vis:'private',modified:Date.now()},{id:'fixture-js',name:'script.js',content:'const answer = 42;',vis:'private',modified:Date.now()}],versions:[],chat:[],thumb:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='}]},prefs:{editor:{mode:'full',autoSave:false}},blobs:{}};
await page.waitForFunction(()=>document.readyState==='complete',{timeout:20000});
assert.ok((await page.content()).includes('monacoHost'),'Bundled entry point missing editor markup');
await page.route('**/*',async r=>{const url=new URL(r.request().url());if(url.origin!==origin) return r.abort(); if(!url.pathname.startsWith('/api/')) return r.continue();const body=url.pathname==='/api/me'?{user:'fixture'}:url.pathname==='/api/data'?{data:fixture,version:1}:url.pathname==='/api/health'?{ok:true}:{ok:true,items:[],messages:[],inbox:[],version:1};await r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});});
await page.evaluate(()=>localStorage.setItem('cc.token','isolated-test-token'));
await page.goto(origin+'/index.html',{waitUntil:'domcontentloaded'});
await page.getByRole('article',{name:'Open Monaco smoke fixture'}).click({timeout:20000});
await page.waitForFunction(()=>document.querySelector('#editorEngine')?.textContent==='MONACO',null,{timeout:30000});
assert.deepEqual(await page.evaluate(()=>monaco.editor.getModels().map(m=>({value:m.getValue(),lang:m.getLanguageId()}))),[{value:'<h1>Real Monaco</h1>',lang:'html'}]);
assert.equal(await page.locator('#monacoHost .monaco-editor').count(),1);
await page.locator('#monacoHost .view-lines').click();await page.keyboard.press('End');await page.keyboard.type('<!-- verified -->');
await page.waitForFunction(()=>monaco.editor.getModels()[0].getValue().includes('<!-- verified -->'),null,{timeout:15000});
console.log('Actual API33 installed APK WebView mounted and typed with bundled Monaco, isolated account fixture, networking disabled.');
}finally{await browser.close();}
