/* Trwałe parowanie urządzenia. Sekret odświeżający Google pozostaje wyłącznie
   na serwerze; przeglądarka przechowuje nieeksportowalny klucz urządzenia. */
(() => {
  'use strict';
  const C=window.NT_CONFIG||{}, enc=new TextEncoder();
  const b64=a=>{let s='';for(const x of new Uint8Array(a))s+=String.fromCharCode(x);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');};
  const from64=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0));
  const digest=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
  let db,identity;
  function backend(){const u=C.durableBackend;if(!/^https:\/\/[a-z0-9.-]+\.run\.app$/.test(u||''))throw Error('Trwałe logowanie nie jest skonfigurowane.');return u;}
  function open(){if(db)return Promise.resolve(db);return db=new Promise((ok,no)=>{const r=indexedDB.open('notatnik-private-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error||Error('Nie udało się otworzyć pamięci logowania.'));r.onblocked=()=>no(Error('Zamknij drugą kartę Notatnika i spróbuj ponownie.'));});}
  async function read(k){const d=await open();return new Promise((ok,no)=>{const r=d.transaction('state').objectStore('state').get(k);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}
  async function write(k,v){const d=await open();return new Promise((ok,no)=>{const t=d.transaction('state','readwrite');t.objectStore('state').put(v,k);t.oncomplete=ok;t.onerror=()=>no(t.error||Error('Nie udało się zachować stanu logowania.'));t.onabort=()=>no(t.error||Error('Zapis logowania został przerwany.'));});}
  async function getIdentity(){if(identity)return identity;identity=await read('identity');if(identity)return identity;
    const kp=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const exported=await crypto.subtle.exportKey('jwk',kp.publicKey),jwk={kty:'EC',crv:'P-256',x:exported.x,y:exported.y};
    identity={jwk,id:await digest(enc.encode(JSON.stringify(jwk))),privateKey:kp.privateKey};await write('identity',identity);return identity;}
  async function signed(path,value){
    const i=await getIdentity(),raw=JSON.stringify(value),ts=String(Date.now()),nonce=b64(crypto.getRandomValues(new Uint8Array(16)));
    const msg=['notatnik-auth-v1',path,ts,nonce,await digest(enc.encode(raw))].join('\n');
    const sig=b64(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},i.privateKey,enc.encode(msg)));
    let r;try{r=await fetch(backend()+path,{method:'POST',headers:{'Content-Type':'application/json','X-Device':i.id,'X-Time':ts,'X-Nonce':nonce,'X-Signature':sig},body:raw,cache:'no-store',signal:AbortSignal.timeout(30000)});}catch{const e=Error('Nie udało się połączyć z usługą logowania. Dane lokalne i oczekujące zmiany są zachowane.');e.transient=true;throw e;}
    let body={};try{body=await r.json()}catch{}
    if(!r.ok){const e=Error(body.error||'Usługa logowania odrzuciła żądanie.');e.status=r.status;e.reason=body.reason;e.transient=r.status>=500||r.status===429;e.reauth=r.status===401;throw e;}return body;
  }
  async function pairStart(setupCode){const i=await getIdentity(),p=await signed('/pair/start',{jwk:i.jwk,setupCode});await write('pair',{state:p.state,startedAt:Date.now()});return p.url;}
  async function pairStatus(){const p=await read('pair');if(!p?.state)throw Error('Nie ma oczekującego parowania.');if(Date.now()-p.startedAt>600000){await write('pair',null);const e=Error('Czas parowania minął. Zacznij jeszcze raz.');e.status=410;throw e;}const r=await signed('/pair/status',{state:p.state});if(['paired','failed','cancelled'].includes(r.status))await write('pair',null);return r;}
  async function getToken(force=false){return signed('/token',{force:!!force});}
  async function hasPair(){return !!(await read('identity'));}
  async function hasPending(){return !!(await read('pair'));}
  async function clearPair(){await write('pair',null);}
  window.NTAuthBackend={pairStart,pairStatus,getToken,hasPair,hasPending,clearPair};
})();
