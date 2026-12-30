// Funding CP Pro V4.0 / LINE Messaging API relay + background market watcher.
// Store all secrets as Worker secrets. Nothing in this file is a real credential.
const DEFAULT={enabled:false,source:'both',threshold:.5,lead:0,mode:'both',dailyLimit:10};
const CONFIG_KEY='funding-config-v4',STATE_KEY='funding-watch-v4';
const MINUTE=60000,HOUR=3600000;
const platforms={bybit:'Bybit',binance:'Binance'};
const pct=x=>(x*100).toFixed(4)+'%';
const tw=x=>new Date(x).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
const dateKey=x=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(x);
const pair=s=>typeof s==='string'&&/^[A-Z0-9]+USDT$/.test(s);
const roundKey=(source,symbol,t)=>source+':'+symbol+':'+Math.round(t/1000);
function validateConfig(c){
 if(!c||typeof c.enabled!=='boolean'||!['bybit','binance','both'].includes(c.source)||!['both','upcoming','settled'].includes(c.mode)||
 !Number.isFinite(c.threshold)||c.threshold<.01||c.threshold>20||!Number.isInteger(c.lead)||c.lead<0||c.lead>480||
 !Number.isInteger(c.dailyLimit)||c.dailyLimit<1||c.dailyLimit>100)throw Error('設定格式錯誤：請核對費率門檻、通知時間與單日上限。');
 return{enabled:c.enabled,source:c.source,threshold:c.threshold,lead:c.lead,mode:c.mode,dailyLimit:c.dailyLimit};
}
function checkEnv(env){
 if(!env.FUNDING_KV)throw Error('尚未連結 FUNDING_KV');
 if(typeof env.RELAY_KEY!=='string'||env.RELAY_KEY.length<24)throw Error('後端 RELAY_KEY 未設定或少於 24 字元');
 if(!env.LINE_CHANNEL_ACCESS_TOKEN||!env.LINE_USER_ID)throw Error('請設定 LINE_CHANNEL_ACCESS_TOKEN 及 LINE_USER_ID');
}
async function readConfig(env){const c=await env.FUNDING_KV.get(CONFIG_KEY,'json');return c?validateConfig(c):{...DEFAULT};}
async function readState(env){const d=await env.FUNDING_KV.get(STATE_KEY,'json');return d&&typeof d==='object'&&d.rounds?d:{rounds:{},day:'',dailyCount:0,lastRun:0,errors:[],note:''};}
async function fetchJSON(url,timeout=12000){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
 try{const r=await fetch(url,{signal:controller.signal,headers:{Accept:'application/json'}});if(!r.ok)throw Error('HTTP '+r.status);return await r.json();}finally{clearTimeout(timer)}
}
async function tickerRates(source){
 let j;
 if(source==='bybit'){
   j=await fetchJSON('https://api.bybit.com/v5/market/tickers?category=linear');
   if(j.retCode!==0||!Array.isArray(j.result?.list))throw Error(j.retMsg||'Bybit tickers 無效');
   return j.result.list.filter(r=>pair(r.symbol)&&r.fundingRate!==''&&r.fundingRate!=null).map(r=>({source,symbol:r.symbol,rate:Number(r.fundingRate),time:Number(r.nextFundingTime)}));
 }
 j=await fetchJSON('https://fapi.binance.com/fapi/v1/premiumIndex');
 if(!Array.isArray(j))throw Error(j.msg||'Binance premiumIndex 無效');
 return j.filter(r=>pair(r.symbol)&&r.lastFundingRate!==''&&r.lastFundingRate!=null).map(r=>({source,symbol:r.symbol,rate:Number(r.lastFundingRate),time:Number(r.nextFundingTime)}));
}
async function actualFunding(round,now){
 const {source,symbol,time}=round,s=encodeURIComponent(symbol);
 let j,rows;
 if(source==='bybit'){
   j=await fetchJSON('https://api.bybit.com/v5/market/funding/history?category=linear&symbol='+s+'&endTime='+now+'&limit=10');
   if(j.retCode!==0||!Array.isArray(j.result?.list))throw Error(j.retMsg||'Bybit funding history 無效');
   rows=j.result.list.filter(r=>r.fundingRate!=null&&r.fundingRate!=='').map(r=>({time:Number(r.fundingRateTimestamp),rate:Number(r.fundingRate)}));
 }else{
   j=await fetchJSON('https://fapi.binance.com/fapi/v1/fundingRate?symbol='+s+'&startTime='+(time-30000)+'&endTime='+Math.min(now,time+30000)+'&limit=20');
   if(!Array.isArray(j))throw Error(j.msg||'Binance funding history 無效');
   rows=j.filter(r=>r.fundingRate!=null&&r.fundingRate!=='').map(r=>({time:Number(r.fundingTime),rate:Number(r.fundingRate)}));
 }
 return rows.filter(r=>Number.isFinite(r.rate)&&Number.isFinite(r.time)&&r.time<=now&&Math.abs(r.time-time)<=30000).sort((a,b)=>Math.abs(a.time-time)-Math.abs(b.time-time))[0]||null;
}
async function stableUUID(key){
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('funding-cp-v4:'+key)));
 const a=digest.slice(0,16);a[6]=(a[6]&15)|80;a[8]=(a[8]&63)|128;
 const h=Array.from(a,v=>v.toString(16).padStart(2,'0')).join('');
 return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
}
async function pushLine(env,message,retryKey){
 const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),12000);
 try{
 const res=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{'Authorization':'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN,'Content-Type':'application/json','X-Line-Retry-Key':retryKey},body:JSON.stringify({to:env.LINE_USER_ID,messages:[{type:'text',text:message.slice(0,4500)}]}),signal:ctl.signal});
 if(res.ok||(res.status===409&&res.headers.get('x-line-accepted-request-id')))return true;
 // Never return secret, message payload, or raw token-containing exception.
 throw Error('LINE API HTTP '+res.status+(res.status===429?'（配額或頻率限制）':''));
 }finally{clearTimeout(timer)}
}
function direction(r){return r<0?'多方收／空方付':r>0?'空方收／多方付':'無資金費';}
function formatEvent(r,actual){
 const rate=actual?actual.rate:r.rate,t=actual?actual.time:r.time;
 return ['【Funding CP Pro｜'+(actual?'實際結算':'高費率預告')+'】',
   platforms[r.source]+' · '+r.symbol,
   (actual?'已結算':'預估')+' Funding：'+pct(rate)+'｜'+direction(rate),
   '結算時間：'+tw(t)+'（台北）',
   actual?'原預估：'+pct(r.rate):'費率尚可能變動',
   '每 1,000 USDT 名義部位資金費：約 '+(1000*Math.abs(rate)).toFixed(2)+' USDT（不含其他損益）',
   actual?'公開市場費率紀錄，並非個人帳戶入帳證明。':'注意價格變動、滑價、強平及實際結算資格。'
 ].join('\n');
}
function summarize(state,config,now=Date.now()){
 return{lastRun:state.lastRun||0,dailyCount:state.day===dateKey(now)?state.dailyCount||0:0,pending:Object.values(state.rounds||{}).filter(r=>r.time+HOUR>now&&(!r.settledSent&&config.mode!=='upcoming')).length,errors:state.errors||[],note:state.note||''};
}
async function runScan(env,now=Date.now()){
 checkEnv(env);
 const config=await readConfig(env),state=await readState(env);
 const enabledSources=config.source==='both'?['bybit','binance']:[config.source];
 if(!config.enabled)return{config,status:{...summarize(state,config,now),note:'通知已停用；尚未執行本次市場掃描。'}};
 const original=JSON.stringify(state);
 const day=dateKey(now);if(state.day!==day){state.day=day;state.dailyCount=0;}
 const errors=[];let sent=0,tracked=0,checked=0;
 // Keep round records for de-duplication within the event window. Do not backfill alerts on startup.
 for(const [key,r] of Object.entries(state.rounds)){
   if(r.time<now-24*HOUR||!enabledSources.includes(r.source))delete state.rounds[key];
 }
 const market=await Promise.allSettled(enabledSources.map(tickerRates));
 const raw=market.flatMap((r,i)=>{if(r.status==='fulfilled')return r.value;errors.push(platforms[enabledSources[i]]+'：'+(r.reason?.message||'市場 API 失敗'));return[]});
 // Only track rounds that actually reached the configured estimated rate threshold.
 // Limit the active queue to prevent excessive API usage.
 const candidates=raw.filter(r=>Number.isFinite(r.rate)&&Number.isFinite(r.time)&&r.time>now&&r.time<=now+24*HOUR&&Math.abs(r.rate)*100>=config.threshold&&(!config.lead||r.time-now<=config.lead*MINUTE)).sort((a,b)=>Math.abs(b.rate)-Math.abs(a.rate));
 let activeCount=Object.values(state.rounds).filter(r=>r.time+HOUR>now&&!r.settledSent).length;
 for(const r of candidates){
   const key=roundKey(r.source,r.symbol,r.time);
   // Once tracked, retain the qualifying prediction for the subsequent settlement message.
   if(state.rounds[key])continue;
   if(activeCount>=100)break;
   state.rounds[key]={...r,upcomingSent:false,settledSent:false};activeCount++;tracked++;
 }
 // Retry key is deterministic for every exchange/symbol/round/message type.
 // This guards both retries and concurrent browser-triggered / cron scans.
 const canSend=()=>state.dailyCount<config.dailyLimit&&sent<6;
 async function send(r,type,actual){
   if(!canSend())return false;
   const key=roundKey(r.source,r.symbol,r.time)+':'+type;
   try{await pushLine(env,formatEvent(r,actual),await stableUUID(key));state.dailyCount++;sent++;return true;}
   catch(e){if(errors.length<12)errors.push(platforms[r.source]+' '+r.symbol+' '+type+'：'+(e.message||'LINE 發送失敗'));return false;}
 }
 // Actual confirmations first, rather than allowing new notifications to starve the settlement queue.
 if(config.mode!=='upcoming'){
   const due=Object.values(state.rounds).filter(r=>!r.settledSent&&r.time<=now&&r.time+HOUR>=now).sort((a,b)=>a.time-b.time).slice(0,8);
   if(canSend()){
     const settled=await Promise.allSettled(due.map(r=>actualFunding(r,now)));checked=due.length;
     for(let i=0;i<due.length&&canSend();i++){
       const r=due[i],result=settled[i];if(result.status==='rejected'){if(errors.length<12)errors.push(platforms[r.source]+' '+r.symbol+' 結算 API：'+(result.reason?.message||'錯誤'));continue;}
       if(result.value&&await send(r,'settled',result.value)){r.settledSent=true;r.actualRate=result.value.rate;}
     }
   }
 }
 if(config.mode!=='settled'){
   // Only notify on a currently observed qualifying rate, never a stale estimate.
   for(const candidate of candidates){if(!canSend())break;const r=state.rounds[roundKey(candidate.source,candidate.symbol,candidate.time)];
     if(!r||r.upcomingSent)continue;
     r.rate=candidate.rate;
     if(await send(r,'upcoming',null))r.upcomingSent=true;
   }
 }
 const pending=Object.values(state.rounds).filter(r=>r.time+HOUR>now&&!r.settledSent&&config.mode!=='upcoming').length;
 // Record status every 5 minutes or when something actually changes, reducing KV writes.
 const note='監控 '+enabledSources.map(x=>platforms[x]).join(' / ')+'｜本次符合門檻 '+candidates.length+'｜新增追蹤 '+tracked+'｜查詢實際結算 '+checked+'｜本次受理 '+sent+(state.dailyCount>=config.dailyLimit?'｜已達當日自動訊息上限':'');
 const changed=JSON.stringify(state)!==original||JSON.stringify(state.errors||[])!==JSON.stringify(errors);
 if(changed||now-(state.lastRun||0)>=5*MINUTE){
   state.lastRun=now;state.errors=errors;state.note=note;await env.FUNDING_KV.put(STATE_KEY,JSON.stringify(state));
 }
 // Manual scan returns its own fresh time and status even when a write was unnecessary.
 return{config,status:{lastRun:now,dailyCount:state.dailyCount,pending,errors,note}};
}
function corsHeaders(request,env){
 const origin=request.headers.get('Origin'),allowed=String(env.ALLOWED_ORIGIN||'').split(',').map(x=>x.trim()).filter(Boolean);
 const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin'};
 if(origin&&allowed.includes(origin))Object.assign(headers,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'600'});
 return{origin,allowed:!origin||allowed.includes(origin),headers};
}
function safeEqual(a,b){
 if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
 let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;
}
async function handle(request,env){
 const cors=corsHeaders(request,env);
 const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:cors.headers});
 if(!cors.allowed)return reply({ok:false,error:'此頁面網域不在 ALLOWED_ORIGIN'},403);
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors.headers});
 const bearer=request.headers.get('Authorization')||'';
 if(!env.RELAY_KEY||env.RELAY_KEY.length<24||!safeEqual(bearer,'Bearer '+env.RELAY_KEY))return reply({ok:false,error:'通知後端驗證失敗'},401);
 try{
   checkEnv(env);
   const path=new URL(request.url).pathname;
   if(path==='/status'&&request.method==='GET'){const config=await readConfig(env),state=await readState(env);return reply({ok:true,config,status:summarize(state,config)});}
   if(path==='/config'&&request.method==='POST'){const body=await request.text();if(body.length>4096)return reply({ok:false,error:'設定內容過大'},400);let config;try{config=validateConfig(JSON.parse(body));}catch(e){return reply({ok:false,error:e.message||'設定錯誤'},400);}await env.FUNDING_KV.put(CONFIG_KEY,JSON.stringify(config));return reply({ok:true,config});}
   if(path==='/test'&&request.method==='POST'){await pushLine(env,'【Funding CP Pro】LINE 測試成功。'+tw(Date.now())+'（台北）',crypto.randomUUID());return reply({ok:true});}
   if(path==='/scan'&&request.method==='POST'){return reply({ok:true,...await runScan(env)});}
   return reply({ok:false,error:'不存在的通知 API'},404);
 }catch(e){return reply({ok:false,error:e.message||'通知後端錯誤'},502);}
}
export{runScan,validateConfig,actualFunding,stableUUID,formatEvent,handle};
export default{
 fetch:handle,
 async scheduled(controller,env,ctx){ctx.waitUntil(runScan(env).catch(e=>{console.error('Funding monitor error:',e.message||'unknown');}));}
};
