// Shopify Desk — общая логика уведомлений (страница и service worker)
(function(G){
  'use strict';
  const te = new TextEncoder(), td = new TextDecoder();
  const ub = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const aes = (raw, use) => crypto.subtle.importKey('raw', ub(raw), 'AES-GCM', false, use);
  async function open(key, box){ return JSON.parse(td.decode(await crypto.subtle.decrypt({name:'AES-GCM', iv:ub(box.iv)}, key, ub(box.ct)))); }

  // ---- IndexedDB (та же база, что и у «Запомнить на этом устройстве») ----
  function idb(){ return new Promise((res,rej)=>{ const r=indexedDB.open('storehub',1); r.onupgradeneeded=()=>r.result.createObjectStore('kv'); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); }
  async function kv(mode, fn){ const db=await idb(); return new Promise((res,rej)=>{ const tx=db.transaction('kv',mode); const st=tx.objectStore('kv'); const q=fn(st); tx.oncomplete=()=>res(q&&q.result); tx.onerror=()=>rej(tx.error); }); }
  const get = k => kv('readonly', st=>st.get(k));
  const put = (k,v) => kv('readwrite', st=>st.put(v,k));

  // ---- Настройки по умолчанию ----
  const DEF = {
    call:{on:true, before:15, eve:true},
    pay:{on:true, days:1, time:'10:00', sameDay:true, sticky:true},
    own:{on:true, before:30, morning:true},
    quiet:{on:false, from:'22:00', to:'08:00'},
    vibrate:true
  };
  function settings(s){ const o=JSON.parse(JSON.stringify(DEF)); if(s) for(const k in s){ if(o[k] && typeof o[k]==='object' && typeof s[k]==='object') Object.assign(o[k], s[k]); else o[k]=s[k]; } return o; }

  // ---- Московское время без зависимости от часового пояса устройства ----
  const MSK = 3*3600e3, DAY = 864e5;
  const hm = s => { const [h,m]=String(s||'0:0').split(':').map(Number); return h*60+(m||0); };
  const mskDay = ms => Math.floor((ms+MSK)/DAY)*DAY;               // полночь МСК в «UTC-днях»
  const at = (day, min) => day + min*60e3 - MSK;                   // момент: день + минуты МСК
  const ymd = day => new Date(day).toISOString().slice(0,10);
  const pd = s => Date.UTC(+s.slice(0,4), +s.slice(5,7)-1, +s.slice(8,10));
  const hhmm = min => String(Math.floor(min/60)).padStart(2,'0')+':'+String(min%60).padStart(2,'0');
  const money = n => '$'+Number(n).toFixed(2);
  const DOW = ['вс','пн','вт','ср','чт','пт','сб'];
  const MON = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
  const fday = day => { const d=new Date(day); return `${DOW[d.getUTCDay()]}, ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; };

  function quietShift(t, q){
    if(!q.on) return t;
    const day=mskDay(t), m=Math.round((t-day+MSK)/60e3) % 1440, f=hm(q.from), to=hm(q.to);
    const inQ = f<to ? (m>=f && m<to) : (m>=f || m<to);
    if(!inQ) return t;
    return f<to || m<to ? at(day, to) : at(day+DAY, to);
  }

  // ---- Расписание уведомлений на horizon дней вперёд ----
  // S — данные сотрудника, A — данные админа (или null), now — мс
  function build(S, A, set, now, horizon=45){
    set = settings(set);
    const out=[], d0=mskDay(now), end=d0+horizon*DAY;
    const push = (t, it) => { t = quietShift(t, set.quiet); if(t>now-6*3600e3 && t<=end+DAY) out.push({...it, at:t}); };

    if(set.call.on) for(let d=d0; d<=end; d+=DAY){
      const w=new Date(d).getUTCDay(); if(w!==2 && w!==5) continue;
      push(at(d, 13*60-set.call.before), {key:'call-'+ymd(d), kind:'call', ev:at(d,13*60), title:'Созвон команды в 13:00 МСК', body:'Сегодня, 13:00–15:00 МСК', tab:'cal'});
      if(set.call.eve) push(at(d-DAY, 19*60), {key:'callT-'+ymd(d), kind:'call', title:'Завтра созвон в 13:00 МСК', body:fday(d)+' · 13:00–15:00 МСК', tab:'cal'});
    }

    if(set.pay.on && A && A.finance) A.finance.payments.forEach(p=>{
      const step={M:1,Q:3,Y:12}[p[4]]||1, s=new Date(pd(p[0]));
      for(let k=0;k<400;k++){
        const d=Date.UTC(s.getUTCFullYear(), s.getUTCMonth()+k*step, s.getUTCDate());
        if(d>end) break; if(d<d0) continue;
        const pk=[p[1], p[2], ymd(d)].join('|');
        if(A.finance.paid && A.finance.paid[pk]) continue;
        const base={kind:'pay', done:pk, sticky:set.pay.sticky, tab:'finance'};
        if(set.pay.days>0) push(at(d-set.pay.days*DAY, hm(set.pay.time)), {...base, key:'pay-'+pk+'-pre', title:`Положить ${money(p[3])} — ${p[1]}`, body:`Списание ${set.pay.days===1?'завтра':fday(d)} · ${p[5]||''}`});
        if(set.pay.sameDay) push(at(d, hm(set.pay.time)), {...base, key:'pay-'+pk+'-day', title:`Сегодня списание ${money(p[3])} — ${p[1]}`, body:`Проверьте баланс · ${p[5]||''}`});
      }
    });

    if(set.own.on) (S.events||[]).forEach((e,i)=>{
      const d=pd(e.date); if(d<d0-DAY || d>end) return;
      const body=[e.time&&e.time+' МСК', e.note].filter(Boolean).join(' · ');
      if(e.time) push(at(d, hm(e.time)-set.own.before), {key:'ev-'+i+'-'+e.date+'-t', kind:'own', ev:at(d,hm(e.time)), title:e.title, body:body||fday(d), tab:'cal'});
      if(set.own.morning) push(at(d, 9*60), {key:'ev-'+i+'-'+e.date+'-m', kind:'own', title:'Сегодня: '+e.title, body:body||fday(d), tab:'cal'});
    });
    return out.sort((a,b)=>a.at-b.at);
  }

  // Текст в момент показа: «через N мин» для созвонов и событий со временем
  function render(it, now){
    let body=it.body;
    if(it.ev){ const m=Math.round((it.ev-now)/60e3); if(m>1) body=`Через ${m} мин · `+body; else if(m>=-5) body='Начинается сейчас · '+body; }
    return {title:it.title, body};
  }

  // ---- Полный пересчёт из сохранённого входа (используется service worker) ----
  async function loadSession(){
    const rec = await get('session'); if(!rec) return null;
    return JSON.parse(td.decode(await crypto.subtle.decrypt({name:'AES-GCM', iv:rec.iv}, rec.dk, rec.ct)));
  }
  async function decrypt(payload, vault){
    const S = await open(await aes(payload.staffKey,['decrypt']), vault.staff);
    const A = payload.role==='admin' ? await open(await aes(payload.adminKey,['decrypt']), vault.admin) : null;
    return {S, A};
  }

  // ---- Отправка расписания на сервер уведомлений (только моменты, без текста) ----
  const b64 = s => btoa(unescape(encodeURIComponent(s)));
  async function upload(S, list){
    const cfg=S.push; if(!cfg || !cfg.token || !cfg.repo) return 'nocfg';
    const sub=await get('pushSub'); if(!sub) return 'nosub';
    let id=await get('devId'); if(!id){ id=Array.from(crypto.getRandomValues(new Uint8Array(8)),b=>b.toString(16).padStart(2,'0')).join(''); await put('devId', id); }
    const times=list.filter(x=>x.at>Date.now()).map(x=>x.at); const uniq=[...new Set(times)];
    const body={sub, times:uniq, updated:new Date().toISOString()};
    const sig=JSON.stringify([sub.endpoint, uniq]);
    if(sig===await get('pushSig')) return 'same';
    const url=`https://api.github.com/repos/${cfg.repo}/contents/devices/${id}.json`, h={Authorization:'Bearer '+cfg.token, 'X-GitHub-Api-Version':'2022-11-28'};
    let sha; try{ const r=await fetch(url,{headers:h, cache:'no-store'}); if(r.ok) sha=(await r.json()).sha; }catch(e){}
    const r=await fetch(url,{method:'PUT', headers:{...h,'Content-Type':'application/json'}, body:JSON.stringify({message:'device '+id, content:b64(JSON.stringify(body)), sha})});
    if(!r.ok) throw new Error('upload '+r.status);
    await put('pushSig', sig); return 'ok';
  }
  async function removeDevice(S){
    const cfg=S&&S.push, id=await get('devId'); if(!cfg||!cfg.token||!id) return;
    const url=`https://api.github.com/repos/${cfg.repo}/contents/devices/${id}.json`, h={Authorization:'Bearer '+cfg.token, 'X-GitHub-Api-Version':'2022-11-28'};
    try{ const r=await fetch(url,{headers:h, cache:'no-store'}); if(r.ok){ const sha=(await r.json()).sha; await fetch(url,{method:'DELETE', headers:{...h,'Content-Type':'application/json'}, body:JSON.stringify({message:'remove '+id, sha})}); } }catch(e){}
    await put('pushSig', null);
  }

  // Показ того, что уже наступило (и не показывалось). lead — сколько мс «вперёд» допускаем
  async function showDue(reg, list, now, lead=0){
    const set=settings(await get('nset'));
    const shown=(await get('shown'))||{}; let n=0;
    for(const it of list){
      if(it.at>now+lead || it.at<now-3*3600e3 || shown[it.key]) continue;
      const r=render(it, now);
      await reg.showNotification(r.title, {body:r.body, tag:it.key, icon:'icon-192.png', badge:'badge-96.png', vibrate: set.vibrate?[180,90,180]:undefined, silent: !set.vibrate, requireInteraction: !!it.sticky, data:{tab:it.tab||'today'}, timestamp: it.ev||it.at});
      shown[it.key]=now; n++;
    }
    for(const k in shown) if(now-shown[k]>20*DAY) delete shown[k];
    await put('shown', shown); return n;
  }

  G.REM = {DEF, settings, build, render, get, put, loadSession, decrypt, upload, removeDevice, showDue, fday, hhmm, mskDay, at, DAY};
})(self);
