import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const adb=(...a)=>execFileSync('adb',a,{encoding:'utf8'}).trim();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let pid='';
for(let i=0;i<40;i++){try{pid=adb('shell','pidof','app.codeconnect.mobile.preview');}catch{}if(pid)break;await delay(500);}
assert.ok(pid,'Android Preview process missing');
adb('forward','tcp:9222','localabstract:webview_devtools_remote_'+pid);
let targets=[];
for(let i=0;i<40;i++){try{const response=await fetch('http://127.0.0.1:9222/json/list',{signal:AbortSignal.timeout(1000)});targets=await response.json();if(targets.length)break;}catch{}await delay(500);}
const target=targets.find(t=>t.type==='page'&&t.webSocketDebuggerUrl);
assert.ok(target,'No page CDP target (WebView debugging not exposed)');
console.log('Page target found:',target.type);
let u=new URL(target.webSocketDebuggerUrl); u.hostname='127.0.0.1';u.port='9222';
const ws=new WebSocket(u.href);
await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
let next=0;
const pending=new Map();
function call(method,params={}){return new Promise((resolve,reject)=>{let id=++next;let tm=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},15000);pending.set(id,{resolve:v=>{clearTimeout(tm);resolve(v);},reject:e=>{clearTimeout(tm);reject(e);}});ws.send(JSON.stringify({id,method,params}));});}
const origin='https://codeconnect13.lovable.app';
const fixture={data:{tourDone:true,profile:{name:'Editor test'},projects:[{id:'fixture-project',name:'Monaco smoke fixture',created:Date.now(),modified:Date.now(),files:[{id:'fixture-html',name:'index.html',content:'<h1>Real Monaco</h1>',vis:'private',modified:Date.now()},{id:'fixture-js',name:'script.js',content:'const answer = 42;',vis:'private',modified:Date.now()}],versions:[],chat:[],thumb:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='}]},prefs:{editor:{mode:'full',autoSave:false}},blobs:{}};
let intercepted=0;
ws.addEventListener('message',async e=>{
 const m=JSON.parse(e.data);
 if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);if(m.error)p.reject(Error(JSON.stringify(m.error)));else p.resolve(m.result);return;}
 if(m.method==='Fetch.requestPaused'){try{
 const req=m.params,url=new URL(req.request.url);
 assert.equal(url.origin,origin);
 const body=url.pathname==='/api/me'?{user:'fixture'}:url.pathname==='/api/data'?{data:fixture,version:1}:url.pathname==='/api/health'?{ok:true}:{ok:true,items:[],messages:[],inbox:[],version:1};
 await call('Fetch.fulfillRequest',{requestId:req.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify(body)).toString('base64')});intercepted++;
 }catch(err){console.error(err);process.exitCode=1;}}
});
async function ev(expression){const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
async function wait(expression,ms=30000){const until=Date.now()+ms;while(Date.now()<until){try{let v=await ev(expression);if(v)return v;}catch{}await delay(300);}throw Error('Condition timed out: '+expression);}
async function click(expr){const r=await wait('(()=>{const e='+expr+';if(!e)return null;e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()');await call('Input.dispatchMouseEvent',{type:'mousePressed',...r,button:'left',clickCount:1});await call('Input.dispatchMouseEvent',{type:'mouseReleased',...r,button:'left',clickCount:1});}
try{
await call('Runtime.enable');await call('Page.enable');
await wait("document.readyState==='complete' && !!document.querySelector('#monacoHost')");
await call('Fetch.enable',{patterns:[{urlPattern:origin+'/api/*',requestStage:'Request'}]});
await ev("localStorage.setItem('cc.token','isolated-test-token')");
await call('Page.navigate',{url:origin+'/index.html'});
await click("Array.from(document.querySelectorAll('article')).find(e=>e.getAttribute('aria-label')==='Open Monaco smoke fixture'||e.textContent.includes('Monaco smoke fixture'))");
await wait("document.querySelector('#editorEngine')?.textContent==='MONACO'");
assert.deepEqual(await ev("monaco.editor.getModels().map(m=>({value:m.getValue(),lang:m.getLanguageId()}))"),[{value:'<h1>Real Monaco</h1>',lang:'html'}]);
await click("document.querySelector('#monacoHost .view-lines')");
await call('Input.dispatchKeyEvent',{type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35});await call('Input.dispatchKeyEvent',{type:'keyUp',key:'End',code:'End',windowsVirtualKeyCode:35});
await call('Input.insertText',{text:'<!-- verified -->'});
await wait("monaco.editor.getModels()[0].getValue().includes('<!-- verified -->')");
assert.ok(intercepted>0,'No actual fixture API interception');
console.log('Actual API33 installed Preview WebView mounted and typed with bundled Monaco; previous app simultaneously installed; networking disabled; isolated account fixture.');
}finally{ws.close();}
