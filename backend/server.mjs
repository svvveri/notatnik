import http from 'node:http';
import { randomBytes, createHash, createCipheriv, createDecipheriv, createPublicKey, verify, timingSafeEqual } from 'node:crypto';
import { Firestore } from '@google-cloud/firestore';

const OAUTH_ERRORS=new Set(['access_denied','invalid_request','invalid_client','invalid_grant','unauthorized_client','unsupported_grant_type','invalid_scope','server_error','temporarily_unavailable']);
const oauthEnum=x=>typeof x==='string'&&OAUTH_ERRORS.has(x)?x:'unrecognized';
const hex=b=>createHash('sha256').update(b).digest('hex');
const b64=b=>Buffer.from(b).toString('base64url');
const rand=()=>b64(randomBytes(32));
const same=(a,b)=>{const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return x.length===y.length&&timingSafeEqual(x,y);};
const requiredScopes=['https://www.googleapis.com/auth/drive.file'];
const SAFE={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
class Fault extends Error{constructor(status,error,reason){super(error);this.status=status;this.reason=reason;}}
const fail=(status,error,reason)=>{throw new Fault(status,error,reason)};

export function createApp({env=process.env,db=new Firestore(),fetchImpl=fetch,now=()=>Date.now()}={}){
  const {NT_GOOGLE_CLIENT_ID:clientId,NT_GOOGLE_CLIENT_SECRET:clientSecret,NT_OWNER_EMAIL:ownerEmail,NT_ENCRYPTION_KEY:encryptionKey,NT_PAIRING_CODE:pairingCode,NT_BASE_URL:baseUrl,NT_APP_ORIGIN:origin='https://svvveri.github.io'}=env;
  const key=Buffer.from(encryptionKey||'','base64');
  if(!clientId||!clientSecret||!ownerEmail||!pairingCode||Buffer.byteLength(pairingCode)<20||key.length!==32||!/^https:\/\/[a-z0-9.-]+\.run\.app$/.test(baseUrl||'')||!/^https:\/\/[a-z0-9.-]+$/.test(origin))throw Error('Missing backend configuration');
  const expectedPairingHash=createHash('sha256').update(pairingCode,'utf8').digest();
  const collection=db.collection('notatnik-auth-v1'),owner=collection.doc('owner'),redirect=baseUrl+'/oauth/callback',appUrl=origin+'/notatnik/';
  const seal=x=>{const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv),body=Buffer.concat([c.update(JSON.stringify(x)),c.final()]);return [iv,c.getAuthTag(),body].map(b64).join('.');};
  const unseal=x=>{const [iv,tag,body]=x.split('.').map(s=>Buffer.from(s,'base64url')),d=createDecipheriv('aes-256-gcm',key,iv);d.setAuthTag(tag);return JSON.parse(Buffer.concat([d.update(body),d.final()]).toString());};
  const pairRef=state=>{if(!/^[-_A-Za-z0-9]{43}$/.test(state||''))fail(400,'Nieprawidłowa próba parowania.');return collection.doc('pair-'+hex(state));};
  const deviceRef=id=>{if(!/^[a-f0-9]{64}$/.test(id||''))fail(401,'To urządzenie nie jest sparowane.');return collection.doc('device-'+id);};
  function publicJwk(j){if(j?.kty!=='EC'||j.crv!=='P-256'||!/^[-_A-Za-z0-9]{43}$/.test(j.x||'')||!/^[-_A-Za-z0-9]{43}$/.test(j.y||'')||j.d)fail(400,'Nieprawidłowy klucz urządzenia.');return {kty:'EC',crv:'P-256',x:j.x,y:j.y};}
  function deviceId(j){return hex(JSON.stringify(publicJwk(j)));}
  function signed(req,path,raw,j){
    const ts=String(req.headers['x-time']||''),nonce=String(req.headers['x-nonce']||''),sig=String(req.headers['x-signature']||'');
    if(!/^\d{13}$/.test(ts)||Math.abs(now()-Number(ts))>90000||!/^[-_A-Za-z0-9]{22}$/.test(nonce)||!/^[-_A-Za-z0-9]{86}$/.test(sig))fail(401,'Potwierdzenie urządzenia wygasło.');
    const message=['notatnik-auth-v1',path,ts,nonce,hex(raw)].join('\n');
    if(!verify('sha256',Buffer.from(message),{key:createPublicKey({key:publicJwk(j),format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')))fail(401,'Nieprawidłowe potwierdzenie urządzenia.');
    return nonce;
  }
  async function body(req){let n=0,a=[];for await(const c of req){n+=c.length;if(n>256*1024)fail(413,'Żądanie jest za duże.');a.push(c);}const raw=Buffer.concat(a);let value;try{value=JSON.parse(raw);}catch{fail(400,'Nieprawidłowe żądanie.');}return {raw,value};}
  function send(res,status,value,headers={}){res.writeHead(status,{...SAFE,'Content-Type':'application/json; charset=utf-8',...headers});res.end(JSON.stringify(value));}
  function cors(req){return req.headers.origin===origin?{'Access-Control-Allow-Origin':origin,'Vary':'Origin','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type,X-Device,X-Time,X-Nonce,X-Signature'}:{};}
  async function tokenRequest(params){let r;try{r=await fetchImpl('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,...params}),signal:AbortSignal.timeout(20000)});}catch{fail(503,'Google nie odpowiada.','network_error');}
    let j={};try{j=await r.json();}catch{}if(!r.ok||!j.access_token)fail(j.error==='invalid_grant'?401:503,'Google nie potwierdziło sesji.',oauthEnum(j.error));return j;}
  let tokenCache=null,refreshFlight=null;
  async function accessToken(force=false){if(!force&&tokenCache&&tokenCache.until>now())return tokenCache; if(refreshFlight)return refreshFlight;
    refreshFlight=(async()=>{const s=await owner.get();if(!s.exists)fail(401,'Połącz konto Google.');const grant=unseal(s.data().grant),t=await tokenRequest({grant_type:'refresh_token',refresh_token:grant.refresh});
      if(t.refresh_token&&t.refresh_token!==grant.refresh)await owner.update({grant:seal({...grant,refresh:t.refresh_token})});tokenCache={value:t.access_token,until:now()+Math.max(1,Number(t.expires_in||3600)-60)*1000,expiresIn:Number(t.expires_in||3600)};return tokenCache;})();
    try{return await refreshFlight;}finally{refreshFlight=null;}}
  async function verifyDevice(req,path,raw){const id=String(req.headers['x-device']||''),ref=deviceRef(id);await db.runTransaction(async tx=>{const s=await tx.get(ref);if(!s.exists||s.data().revoked)fail(401,'To urządzenie wymaga ponownego połączenia.');const d=s.data(),nonce=signed(req,path,raw,d.jwk),n=(d.nonces||[]).filter(x=>x.t>now()-180000);if(n.some(x=>x.n===nonce))fail(401,'Powtórzone żądanie.');if(n.length>=180)fail(429,'Za dużo żądań. Spróbuj za chwilę.');n.push({n:nonce,t:now()});tx.update(ref,{nonces:n});});}
  function validPairingCode(value){const candidate=createHash('sha256').update(typeof value==='string'?value:'','utf8').digest();const equal=timingSafeEqual(candidate,expectedPairingHash);return equal&&typeof value==='string'&&Buffer.byteLength(value)===Buffer.byteLength(pairingCode);}
  async function pairStart(req,j,raw){if(!validPairingCode(j.setupCode))fail(403,'Nieprawidłowy kod konfiguracji.');const k=publicJwk(j.jwk),id=deviceId(k);if(req.headers['x-device']!==id)fail(401,'Nieprawidłowe urządzenie.');signed(req,'/pair/start',raw,k);
    const state=rand(),verifier=rand(),challenge=b64(createHash('sha256').update(verifier).digest());await pairRef(state).create({id,jwk:k,verifier:seal({verifier}),phase:'started',expires:now()+600000,statusNonces:[]});
    const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');u.search=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',scope:['openid','email',...requiredScopes].join(' '),access_type:'offline',prompt:'consent',state,code_challenge:challenge,code_challenge_method:'S256'}).toString();return {state,url:u.href};}
  async function pairStatus(req,j,raw){const ref=pairRef(j.state),id=String(req.headers['x-device']||'');return db.runTransaction(async tx=>{const s=await tx.get(ref),d=s.data();if(!d||d.id!==id||d.expires<now())fail(403,'Parowanie wygasło albo należy do innego urządzenia.');const nonce=signed(req,'/pair/status',raw,d.jwk),old=(d.statusNonces||[]).filter(x=>x.t>now()-180000);if(old.some(x=>x.n===nonce))fail(401,'Powtórzone żądanie.');old.push({n:nonce,t:now()});
      if(['started','exchanging'].includes(d.phase)){tx.update(ref,{statusNonces:old});return {status:'pending'};}
      if(d.phase==='cancelled'||d.phase==='failed'){tx.delete(ref);return {status:d.phase,reason:d.failure||undefined};}
      if(d.phase==='paired'){const dev=await tx.get(deviceRef(id));if(!dev.exists||dev.data().revoked)fail(401,'Urządzenie zostało odłączone.');tx.update(ref,{statusNonces:old});return {status:'paired'};}
      if(d.phase!=='complete'||!d.grant||!d.stateHash||d.stateHash!==hex(j.state))fail(403,'Nieprawidłowe parowanie.');
      const previous=await tx.get(owner),next=unseal(d.grant);if(previous.exists&&unseal(previous.data().grant).sub!==next.sub)fail(403,'Połączono inne konto Google.');
      tx.set(owner,{grant:d.grant});tx.set(deviceRef(id),{jwk:d.jwk,nonces:[],revoked:false,pairedAt:now()});tx.set(ref,{phase:'paired',id:d.id,jwk:d.jwk,stateHash:d.stateHash,expires:now()+600000,statusNonces:old});tokenCache=null;return {status:'paired'};});}
  async function oauthCallback(url,res){let state,ref,p;
    try{state=url.searchParams.get('state');ref=pairRef(state);p=await db.runTransaction(async tx=>{const s=await tx.get(ref),d=s.data();if(!d||d.expires<now()||d.phase!=='started')fail(400,'Parowanie wygasło.');const err=url.searchParams.get('error');if(err){tx.update(ref,{phase:err==='access_denied'?'cancelled':'failed',failure:oauthEnum(err)});return null;}if(!url.searchParams.get('code')){tx.update(ref,{phase:'failed',failure:'missing_code'});return null;}tx.update(ref,{phase:'exchanging'});return d;});}
    catch{res.writeHead(400,{...SAFE,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});res.end(callbackPage('Nie udało się potwierdzić parowania.','Wróć do Notatnika i rozpocznij połączenie ponownie.'));return;}
    if(!p){res.writeHead(200,{...SAFE,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});res.end(callbackPage('Zgoda nie została udzielona.','Wróć do Notatnika.'));return;}
    let failure='oauth_unavailable';try{const grant=await tokenRequest({grant_type:'authorization_code',code:url.searchParams.get('code'),redirect_uri:redirect,code_verifier:unseal(p.verifier).verifier});
      const granted=String(grant.scope||'').split(' ');if(!grant.refresh_token||!requiredScopes.every(s=>granted.includes(s)))fail(403,'Google nie zwróciło trwałej zgody.','missing_permissions');
      let r;try{r=await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+grant.access_token},signal:AbortSignal.timeout(20000)});}catch{fail(503,'Nie udało się potwierdzić konta Google.','userinfo_unavailable');}if(!r.ok)fail(503,'Nie udało się potwierdzić konta Google.','userinfo_unavailable');
      const who=await r.json();if(who.email_verified!==true||String(who.email).toLowerCase()!==ownerEmail.toLowerCase()||!who.sub)fail(403,'Zaloguj się na konto właściciela.','owner_mismatch');
      await ref.update({phase:'complete',grant:seal({refresh:grant.refresh_token,sub:who.sub}),stateHash:hex(state),verifier:'',expires:now()+600000});
    }catch(e){if(e instanceof Fault)failure=e.reason||'unrecognized';try{const latest=await ref.get();if(latest.data()?.phase==='exchanging')await ref.update({phase:'failed',failure});}catch{}res.writeHead(e?.status||503,{...SAFE,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});res.end(callbackPage('Nie udało się zakończyć logowania.','Wróć do Notatnika i spróbuj ponownie. Kod ani szczegóły tokenu nie są wyświetlane.'));return;}
    res.writeHead(200,{...SAFE,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"});res.end(callbackPage('Google połączony.','Wróć do Notatnika na tym urządzeniu. Parowanie zakończy się automatycznie.',appUrl+'?pair=resume'));
  }
  function callbackPage(title,text,href){return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Notatnik tekstów</title><body style="font:18px system-ui;max-width:38rem;margin:10vh auto;padding:24px;color:#222"><h1>${title}</h1><p>${text}</p>${href?`<p><a href="${href}">Wróć do Notatnika</a></p>`:''}</body>`;}
  async function route(req,res){const u=new URL(req.url,'http://localhost'),path=u.pathname,c=cors(req);try{
    if(req.method==='GET'&&path==='/health')return send(res,200,{ok:true});
    if(req.method==='GET'&&path==='/oauth/callback')return oauthCallback(u,res);
    if(req.headers.origin!==origin)fail(403,'Nieprawidłowe źródło żądania.');
    if(req.method==='OPTIONS'){res.writeHead(204,{...SAFE,...c});res.end();return;}
    if(req.method!=='POST')fail(405,'Niedozwolone żądanie.');const {raw,value}=await body(req);
    if(path==='/pair/start')return send(res,200,await pairStart(req,value,raw),c);
    if(path==='/pair/status')return send(res,200,await pairStatus(req,value,raw),c);
    if(path==='/token'){await verifyDevice(req,path,raw);const t=await accessToken(value.force===true);return send(res,200,{access_token:t.value,expires_in:Math.max(1,Math.floor((t.until-now())/1000))},c);}
    fail(404,'Nieznany adres.');
  }catch(e){if(!res.headersSent)send(res,e instanceof Fault?e.status:503,{error:e instanceof Fault?e.message:'Usługa logowania jest chwilowo niedostępna.',...(e instanceof Fault&&e.reason?{reason:e.reason}:{})},c);else res.end();}}
  return http.createServer((req,res)=>{route(req,res).catch(()=>{if(!res.headersSent)send(res,503,{error:'Usługa logowania jest chwilowo niedostępna.'});else res.end();});});
}

if(import.meta.url===`file://${process.argv[1]}`){const server=createApp();server.listen(Number(process.env.PORT||8080),'0.0.0.0');}
