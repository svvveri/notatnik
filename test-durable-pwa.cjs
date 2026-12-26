const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=__dirname, fixtureDoc=()=>({v:1,teksty:[{id:'fixture-remote',tytul:'Remote technical fixture',tresc:'Neutral technical record.',tagi:[],zmieniono:10}],usuniete:{}});
function staticServer(){return http.createServer((req,res)=>{if(req.url.startsWith('/fixture-consent')){res.writeHead(200,{'Content-Type':'text/html'});res.end('<title>Mock consent</title><p>Neutral authorization fixture</p>');return;}const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '')||'index.html',file=path.join(root,rel);if(!file.startsWith(root)){res.writeHead(403);res.end();return;}fs.readFile(file,(e,b)=>{if(e){res.writeHead(404);res.end();return;}const type=file.endsWith('.js')?'text/javascript':file.endsWith('.html')?'text/html':file.endsWith('.webmanifest')?'application/manifest+json':'application/octet-stream';res.writeHead(200,{'Content-Type':type});res.end(b);});});}
async function main(){
 const server=staticServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const appUrl=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 try{
  const context=await browser.newContext();let paired=false,knownDevice='',pollCount=0,filesCreated=0,mediaWrites=[],pairStartCount=0;let missingFile=false,revoked=false,rejectNextDrive401=true,forcedTokenRequests=0;
  await context.route('**/config.js',r=>r.fulfill({contentType:'text/javascript',body:"window.NT_CONFIG={clientId:'fixture-client-id',durableBackend:'https://notatnik-auth.example.run.app'};"}));
  await context.route('https://accounts.google.com/**',r=>r.fulfill({status:200,contentType:'text/javascript',body:''}));
  await context.route('https://notatnik-auth.example.run.app/**',async route=>{
    const req=route.request(),u=new URL(req.url()),h=req.headers(),cors={'Access-Control-Allow-Origin':appUrl.slice(0,-1),'Access-Control-Allow-Headers':'Content-Type,X-Device,X-Time,X-Nonce,X-Signature','Access-Control-Allow-Methods':'POST, OPTIONS'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:cors});
    const body=req.postDataJSON()||{};knownDevice=h['x-device'];
    if(u.pathname==='/token'){if(revoked||!paired)return route.fulfill({status:401,headers:cors,contentType:'application/json',body:JSON.stringify({error:'Pair device again'})});if(body.force)forcedTokenRequests++;return route.fulfill({status:200,headers:cors,contentType:'application/json',body:JSON.stringify({access_token:'neutral-fixture-access',expires_in:3600})});}
    if(u.pathname==='/pair/start'){pairStartCount++;if(body.setupCode!=='neutral-technical-pairing-code')return route.fulfill({status:403,headers:cors,contentType:'application/json',body:JSON.stringify({error:'Nieprawidłowy kod konfiguracji.'})});if(u.search.includes('neutral-technical-pairing-code'))throw Error('kod trafił do URL');return route.fulfill({status:200,headers:cors,contentType:'application/json',body:JSON.stringify({state:'A'.repeat(43),url:appUrl+'fixture-consent'})});}
    if(u.pathname==='/pair/status'){pollCount++;if(pollCount>=2)paired=true;return route.fulfill({status:200,headers:cors,contentType:'application/json',body:JSON.stringify({status:paired?'paired':'pending'})});}
    return route.fulfill({status:404,headers:cors,contentType:'application/json',body:'{}'});
  });
  await context.route('https://www.googleapis.com/**',async route=>{
    const u=new URL(route.request().url()),q=u.searchParams.get('q')||'';
    if(rejectNextDrive401&&u.pathname==='/drive/v3/files'&&route.request().method()==='GET'){rejectNextDrive401=false;return route.fulfill({status:401,json:{error:{message:'technical fixture expiry'}}});}
    if(u.pathname==='/drive/v3/files'&&route.request().method()==='GET'&&q.includes("name='!Teksty'"))return route.fulfill({json:{files:[{id:'fixture-folder',owners:[{me:true}],shared:false}]}});
    if(u.pathname==='/drive/v3/files'&&route.request().method()==='GET'&&q.includes("name='teksty.json'"))return route.fulfill({json:{files:missingFile?[]:[{id:'fixture-file',version:'1',mimeType:'application/json',parents:['fixture-folder'],owners:[{me:true}],shared:false}]}});
    if(u.pathname==='/drive/v3/files/fixture-file'&&u.searchParams.get('alt')==='media')return route.fulfill({json:fixtureDoc()});
    if(u.pathname==='/drive/v3/files/fixture-file')return route.fulfill({json:{version:'1'}});
    if(u.pathname==='/upload/drive/v3/files/fixture-file'){mediaWrites.push(JSON.parse(route.request().postData()));return route.fulfill({json:{version:String(mediaWrites.length+1)}});}
    if(route.request().method()==='POST')filesCreated++;
    return route.fulfill({status:404,json:{error:{message:'fixture route missing'}}});
  });
  const page=await context.newPage();await page.addInitScript(()=>{localStorage.setItem('nt-schema','3');localStorage.setItem('nt-cache',JSON.stringify({teksty:[{id:'fixture-pending',tytul:'Pending technical fixture',tresc:'Local neutral record.',tagi:[],zmieniono:20}],usuniete:{},dirty:true}));});
  await page.goto(appUrl);assert.equal(await page.evaluate(()=>window.NT.mode),'drive');await page.locator('#sync').click();await page.waitForSelector('#login:not([hidden])');await page.locator('#pairCode').fill('neutral-technical-pairing-code');await page.locator('#loginBtn').click();
  await page.waitForFunction(()=>document.querySelector('#sync')?.textContent.includes('zapisano'),{timeout:15000});assert.equal(forcedTokenRequests,1,'401 z Drive powinno odnowić token automatycznie');
  try{await page.waitForFunction(()=>document.querySelector('#cnt')?.textContent.includes('2'),{timeout:10000});}catch(e){console.error('PWA state',await page.evaluate(()=>({cnt:document.querySelector('#cnt')?.textContent,diag:document.querySelector('#diag')?.textContent,login:document.querySelector('#loginMsg')?.textContent,html:document.querySelector('#notes')?.textContent?.slice(0,200)})));throw e;}
  assert.equal(pairStartCount,1);assert.equal(await page.locator('#pairCode').inputValue(),'','kod musi zniknąć z pola po wysłaniu');assert.equal(mediaWrites.length,1,'oczekujący wpis lokalny powinien dojść do istniejącego pliku');assert.equal(mediaWrites[0].teksty.length,2);assert.equal(filesCreated,0,'nie wolno tworzyć nowej bazy');assert.ok(knownDevice);
  const deviceBefore=knownDevice;await page.reload();await page.waitForFunction(()=>document.querySelector('#cnt')?.textContent.includes('2'),{timeout:10000});assert.equal(knownDevice,deviceBefore,'klucz urządzenia powinien przeżyć restart');assert.equal(filesCreated,0);
  assert.equal(await page.evaluate(()=>localStorage.getItem('nt-schema')),'3');assert.ok(await page.evaluate(()=>indexedDB.databases().then(d=>d.some(x=>x.name==='notatnik-private-v1'))));
  const persisted=await page.evaluate(()=>new Promise((resolve,reject)=>{const q=indexedDB.open('notatnik-private-v1',1);q.onsuccess=()=>{const tx=q.result.transaction('state');const g=tx.objectStore('state').getAll();g.onsuccess=()=>resolve(JSON.stringify(g.result));g.onerror=()=>reject(g.error)};q.onerror=()=>reject(q.error)}));
  const browserStorage=await page.evaluate(()=>JSON.stringify(Object.fromEntries(Object.keys(localStorage).map(k=>[k,localStorage.getItem(k)]))));assert.doesNotMatch(persisted,/neutral-technical-pairing-code|neutral-fixture-access|fixture-refresh/);assert.doesNotMatch(browserStorage,/neutral-technical-pairing-code|neutral-fixture-access|fixture-refresh/,'kod/Google token nie mogą trafić do localStorage');
  missingFile=true;const second=await context.newPage();await second.goto(appUrl);await second.waitForFunction(()=>document.querySelector('#diag')?.textContent.includes('Nie znaleziono istniejącego'),{timeout:10000});assert.equal(filesCreated,0,'brak pliku ma zatrzymać sync bez pustej bazy');
  revoked=true;const third=await context.newPage();await third.addInitScript(()=>localStorage.setItem('nt-cache',JSON.stringify({teksty:[{id:'fixture-preserved',tytul:'Preserved fixture',tresc:'Local data remains.',zmieniono:1}],usuniete:{},dirty:true})));await third.goto(appUrl);await third.waitForFunction(()=>document.querySelector('#sync')?.textContent.includes('połącz'),{timeout:10000});assert.ok((await third.evaluate(()=>localStorage.getItem('nt-cache'))).includes('fixture-preserved'),'stara sesja nie może kasować cache');
  console.log('PASS PWA entrypoint: pairing, IndexedDB device persistence, automatic token refresh after Drive 401, local pending merge, existing Drive file only, missing-file fail-closed, revoked-session cache preservation.');
 }finally{await browser.close();await new Promise(r=>server.close(r));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
