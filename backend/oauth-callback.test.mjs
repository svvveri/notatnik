import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createApp } from './server.mjs';

const origin='https://svvveri.github.io';
class MemoryDB{
  constructor(){this.rows=new Map();this.writes=0;}
  collection(name){return {doc:id=>{const key=name+'/'+id;return {get:async()=>{const v=this.rows.get(key);return {exists:!!v,data:()=>structuredClone(v)};},create:async v=>{if(this.rows.has(key))throw Error('already exists');this.writes++;this.rows.set(key,structuredClone(v));},set:async v=>{this.writes++;this.rows.set(key,structuredClone(v));},update:async v=>{if(!this.rows.has(key))throw Error('missing');this.writes++;this.rows.set(key,{...this.rows.get(key),...structuredClone(v)});},delete:async()=>{this.writes++;return this.rows.delete(key)}};}};}
  async runTransaction(fn){const staged=[];const tx={get:async ref=>ref.get(),update:(ref,v)=>staged.push(()=>ref.update(v)),set:(ref,v)=>staged.push(()=>ref.set(v)),delete:ref=>staged.push(()=>ref.delete())};const out=await fn(tx);for(const commit of staged)await commit();return out;}
}
function fixture(){
  const db=new MemoryDB(),env={NT_GOOGLE_CLIENT_ID:'fixture-client-id',NT_GOOGLE_CLIENT_SECRET:'fixture-client-secret',NT_OWNER_EMAIL:'owner@example.invalid',NT_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64'),NT_PAIRING_CODE:'neutral-technical-pairing-code',NT_BASE_URL:'https://notatnik-auth.example.run.app',NT_APP_ORIGIN:origin};
  const calls=[];
  const fetchImpl=async(url,options={})=>{calls.push({url:String(url),options});if(String(url)==='https://oauth2.googleapis.com/token'){
      const p=Object.fromEntries(new URLSearchParams(options.body));if(p.grant_type==='authorization_code')return Response.json({access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600,scope:'openid email https://www.googleapis.com/auth/drive.file'});
      if(p.grant_type==='refresh_token')return Response.json({access_token:'fixture-renewed-access',expires_in:3600});}
    if(String(url)==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json({email:'owner@example.invalid',email_verified:true,sub:'fixture-owner'});
    throw Error('unexpected fixture request');};
  const server=createApp({env,db,fetchImpl});return {server,calls,db};
}
function proof(path,value,privateKey,id){const raw=JSON.stringify(value),ts=String(Date.now()),nonce=randomBytes(16).toString('base64url'),hash=createHash('sha256').update(raw).digest('hex'),message=['notatnik-auth-v1',path,ts,nonce,hash].join('\n'),sig=sign('sha256',Buffer.from(message),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');return {raw,headers:{Origin:origin,'Content-Type':'application/json','X-Device':id,'X-Time':ts,'X-Nonce':nonce,'X-Signature':sig}};}
async function post(base,path,value,privateKey,id){const p=proof(path,value,privateKey,id),r=await fetch(base+path,{method:'POST',headers:p.headers,body:p.raw});return {r,j:await r.json()};}
async function newDevice(){const kp=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),j=kp.publicKey.export({format:'jwk'}),jwk={kty:'EC',crv:'P-256',x:j.x,y:j.y},id=createHash('sha256').update(JSON.stringify(jwk)).digest('hex');return {kp,jwk,id};}
async function pairDevice(base){const d=await newDevice(),started=await post(base,'/pair/start',{jwk:d.jwk,setupCode:'neutral-technical-pairing-code'},d.kp.privateKey,d.id);assert.equal(started.r.status,200);return {...d,state:started.j.state,url:new URL(started.j.url)};}

test('brakujący i błędny kod konfiguracji są odrzucane przed zapisem próby',async t=>{
  const {server,db}=fixture();await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());const base=`http://127.0.0.1:${server.address().port}`,d=await newDevice();
  const missing=await post(base,'/pair/start',{jwk:d.jwk},d.kp.privateKey,d.id);assert.equal(missing.r.status,403);assert.equal(db.writes,0);assert.equal(db.rows.size,0);
  const wrong=await post(base,'/pair/start',{jwk:d.jwk,setupCode:'wrong-neutral-fixture'},d.kp.privateKey,d.id);assert.equal(wrong.r.status,403);assert.equal(db.writes,0);assert.equal(db.rows.size,0);
});

test('rzeczywisty HTTP callback kończy parowanie i odświeża sesję bez zwracania kodu',async t=>{
  const {server,calls}=fixture();await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());const base=`http://127.0.0.1:${server.address().port}`,d=await pairDevice(base);
  assert.equal(d.url.searchParams.has('login_hint'),false);assert.equal(d.url.searchParams.toString().includes('neutral-technical-pairing-code'),false);
  const callback=await fetch(base+'/oauth/callback?state='+encodeURIComponent(d.state)+'&code=neutral-technical-fixture-code');const html=await callback.text();assert.equal(callback.status,200);assert.match(html,/Google połączony/);assert.doesNotMatch(html,/neutral-technical-fixture-code|fixture-access|fixture-refresh|neutral-technical-pairing-code/);
  let status=await post(base,'/pair/status',{state:d.state},d.kp.privateKey,d.id);assert.equal(status.j.status,'paired');
  status=await post(base,'/pair/status',{state:d.state},d.kp.privateKey,d.id);assert.equal(status.j.status,'paired');
  const token=await post(base,'/token',{},d.kp.privateKey,d.id);assert.equal(token.j.access_token,'fixture-renewed-access');assert.ok(token.j.expires_in>0);
  await post(base,'/token',{},d.kp.privateKey,d.id);await post(base,'/token',{force:true},d.kp.privateKey,d.id);
  assert.equal(calls.filter(x=>x.url==='https://oauth2.googleapis.com/token').length,3,'refresh jest współdzielony w cache serwera, a 401 może wymusić nowe odświeżenie');
});

test('callback odrzuca brak kodu i odmowę bez ujawniania szczegółów',async t=>{
  const {server}=fixture();await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());const base=`http://127.0.0.1:${server.address().port}`;
  const denied=await pairDevice(base),d=await fetch(base+'/oauth/callback?state='+encodeURIComponent(denied.state)+'&error=access_denied');const deniedHtml=await d.text();assert.equal(d.status,200);assert.doesNotMatch(deniedHtml,/access_denied|fixture-client-secret/);assert.equal((await post(base,'/pair/status',{state:denied.state},denied.kp.privateKey,denied.id)).j.status,'cancelled');
  const missing=await pairDevice(base),bad=await fetch(base+'/oauth/callback?state='+encodeURIComponent(missing.state));assert.equal(bad.status,200);const result=await post(base,'/pair/status',{state:missing.state},missing.kp.privateKey,missing.id);assert.equal(result.j.status,'failed');assert.equal(result.j.reason,'missing_code');
});

test('stan urządzenia wiąże podpis z nonce; nierozpoznane urządzenie nie dostaje tokenu',async t=>{
  const {server}=fixture();await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());const base=`http://127.0.0.1:${server.address().port}`,d=await pairDevice(base);
  const p=proof('/token',{},d.kp.privateKey,d.id),r=await fetch(base+'/token',{method:'POST',headers:p.headers,body:p.raw});assert.equal(r.status,401);
});
