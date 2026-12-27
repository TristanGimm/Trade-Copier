'use strict';
const app=document.querySelector('#app');
let session={},state={},page=new URL(location.href).searchParams.get('view')||'overview';
let period='all',accountFilter='all',currency='USD',lastFetched=null,refreshing=false,pollTimer=null;
const paths={
 grid:'M3 3h6v6H3z M15 3h6v6h-6z M3 15h6v6H3z M15 15h6v6h-6z',
 chart:'M4 20v-5 M9 20V11 M14 20V8 M19 20V4 M3 10l6-5 5 2 6-5',
 accounts:'M3 5h18v14H3z M3 9h18 M7 14h4',
 copy:'M4 7h15l-4-4 M20 17H5l4 4 M19 7v5 M5 17v-5',
 journal:'M4 3h16v18H4z M4 9h16 M4 15h16 M10 3v18',
 clock:'M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9 M12 7v5l3 2',
 settings:'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
 arrow:'M6 18 18 6 M7 6h11v11',chevron:'m9 5 7 7-7 7',
 refresh:'M20 7v5h-5 M4 17v-5h5 M5 8a8 8 0 0 1 13-3l2 2 M19 16a8 8 0 0 1-13 3l-2-2',
 plus:'M12 5v14 M5 12h14',logout:'M9 3H4v18h5 M9 12h12 M16 7l5 5-5 5',
 shield:'M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6z',
 target:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10 M12 11v2',
 trend:'m3 16 6-6 4 4 8-9 M15 5h6v6',down:'m3 8 6 6 4-4 8 9 M15 19h6v-6',
 check:'m5 12 4 4L19 6',filter:'M3 4h18l-7 8v7l-4 2v-9z',
 download:'M12 3v12 M7 10l5 5 5-5 M4 17v4h16v-4',
 link:'m10 13 4-4 M8 16l-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0 M16 8l2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0',
 spark:'m12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z',
 pause:'M8 5v14 M16 5v14',play:'m8 4 12 8-12 8z',
 menu:'M4 6h16 M4 12h16 M4 18h16',close:'m6 6 12 12 M6 18 18 6',
 info:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 11v6 M12 7v1',
 wifi:'M3 9a14 14 0 0 1 18 0 M6 13a9 9 0 0 1 12 0 M9 17a4 4 0 0 1 6 0 M12 21h.01',
 flame:'M12 3c3 4-1 6 2 8 1-1 2-2 2-4 4 3 5 7 3 11-2 4-9 5-12 1-3-5 2-9 5-16',
 sun:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1 1 M18 18l1 1 M5 19l1-1 M18 6l1-1'
};
const icon=name=>`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]||paths.grid}"/></svg>`;
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=(value,decimals=2)=>value==null||!Number.isFinite(Number(value))?'—':Number(value).toLocaleString('en-GB',{minimumFractionDigits:decimals,maximumFractionDigits:decimals});
const money=(value,ccy=currency)=>value==null||!Number.isFinite(Number(value))?'—':new Intl.NumberFormat('en-GB',{style:'currency',currency:ccy||'USD'}).format(value);
const signed=(value,ccy=currency)=>value==null?'—':(value>0?'+':'')+money(value,ccy);
const pct=value=>value==null?'—':number(value,1)+'%';
const tone=value=>value==null?'':value<0?'negative':value>0?'positive':'';

const DEFAULT_CATALOG=[{key:'XAUUSD',label:'Gold (XAU/USD)',short:'Gold',display:'XAU/USD'},{key:'NAS100',label:'NAS100',short:'NAS100',display:'NAS100'}];
const catalog=()=>state.instrument_catalog&&state.instrument_catalog.length?state.instrument_catalog:DEFAULT_CATALOG;
const instrumentInfo=key=>catalog().find(x=>x.key===key)||{key,label:key,short:key,display:key};
const instrumentLabel=key=>instrumentInfo(key).label||key;
const instrumentDisplay=key=>instrumentInfo(key).display||key;
const accountInstrument=(a,key)=>(a.instruments||[]).find(x=>x.instrument===key);
const symbolRow=(a,symbolId)=>(a.instruments||[]).find(x=>x.symbol_id===symbolId);
const dateTime=ms=>ms?new Date(ms).toLocaleString('en-GB',{timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'short'}):'—';
const nav=[['overview','grid','Overview'],['accounts','accounts','Trading accounts'],['rules','copy','Copy Engine'],['trades','journal','Trade journal'],['analytics','chart','Analytics'],['activity','clock','Activity log'],['settings','settings','Settings']];
if(!nav.some(n=>n[0]===page))page='overview';

async function api(path,body){
 const response=await fetch('/api/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-CSRF-Token':session.csrf||''}:{},body:body?JSON.stringify(body):undefined,cache:'no-store'});
 const data=await response.json();
 if(!response.ok){if(response.status===401&&session.authenticated){session={};auth()}throw new Error(data.error||'Request failed.')}
 return data;
}
function toast(message){const node=document.querySelector('#toast');node.textContent=message;node.style.display='block';clearTimeout(toast.timer);toast.timer=setTimeout(()=>node.style.display='none',5500)}
async function refresh(redraw=true){
 if(refreshing){await refreshing;return refresh(redraw)}
 refreshing=(async()=>{state=await api('state');lastFetched=Date.now();const currencies=[...new Set(state.accounts.map(a=>a.currency).filter(Boolean))];if(currencies.length&&!currencies.includes(currency))currency=currencies[0];if(redraw&&session.authenticated)render()})();
 try{await refreshing;updateConnection();updateRiskPanels()}catch(error){lastFetched=0;updateConnection();throw error}finally{refreshing=false}
}
async function start(){
 try{
  session=await api('session');if(!session.authenticated){auth();return}
  await refresh();await handleCallback();
  clearInterval(pollTimer);pollTimer=setInterval(async()=>{
   if(!session.authenticated)return;
   const editing=!!document.querySelector('.modal-bg')||document.activeElement?.matches('input,select,textarea')||['rules','settings'].includes(page);
   try{await refresh(!editing)}catch(error){toast(error.message)}
  },5000);
 }catch(error){app.innerHTML=`<div class="empty"><h3>Workspace unavailable</h3><p>${esc(error.message)}</p><button id="retry">Try again</button></div>`;document.querySelector('#retry').onclick=start}
}

/* Persistent backdrop behind both the sign-in view and the workspace. It lives
   outside #app, so the five-second state refresh never restarts the clips. */
function backdrop(){
  const wide=document.querySelector('#bg-wide'),tall=document.querySelector('#bg-tall');
  if(!wide||!tall)return;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)'),portrait=matchMedia('(orientation: portrait)');
  const useTall=()=>portrait.matches||innerWidth<innerHeight;
  const apply=()=>{
    const t=useTall(),active=t?tall:wide,idle=t?wide:tall;
    wide.classList.toggle('on',!t);tall.classList.toggle('on',t);
    idle.pause();
    if(reduced.matches)active.pause();else active.play().catch(()=>{});
  };
  const scenes=[['/videos/globe-landscape.mp4','/videos/globe-portrait.mp4'],['/videos/horizon-landscape.mp4','/videos/horizon-portrait.mp4']];
  let index=0;
  apply();
  portrait.addEventListener('change',apply);addEventListener('resize',apply);
  if(!reduced.matches)setInterval(()=>{
    index=(index+1)%scenes.length;
    const t=useTall(),el=t?tall:wide,other=t?wide:tall;
    other.classList.remove('on');el.classList.remove('on');
    el.src=scenes[index][t?1:0];el.load();el.play().catch(()=>{});el.classList.add('on');
  },120000);
  document.addEventListener('visibilitychange',()=>{
    const active=wide.classList.contains('on')?wide:tall;
    if(document.hidden)active.pause();else if(!reduced.matches)active.play().catch(()=>{});
  });
}

/* Navigation button: opens on hover and on click; links point at the local
   ports when this page is served from this machine. */
function navDropdown(){
  const box=document.querySelector('#nav-switch');
  if(!box)return;
  const button=box.querySelector('button');
  let timer=null,openedByHover=false;
  const setOpen=open=>{box.classList.toggle('open',open);button.setAttribute('aria-expanded',open?'true':'false')};
  // Hover opens the menu before the click lands; a click after hovering must
  // not immediately close what the pointer just opened.
  button.onclick=event=>{event.stopPropagation();if(openedByHover){openedByHover=false;return}setOpen(!box.classList.contains('open'))};
  box.onmouseenter=()=>{clearTimeout(timer);if(!box.classList.contains('open')){openedByHover=true;setOpen(true)}};
  box.onmouseleave=()=>{clearTimeout(timer);openedByHover=false;timer=setTimeout(()=>setOpen(false),140)};
  const host=location.hostname;
  if(host!=='localhost'&&host!=='127.0.0.1'&&!/\.local$/.test(host))return;
  const scheme=location.protocol==='https:'?'https':'http';
  box.querySelectorAll('a[data-port]').forEach(link=>{link.href=scheme+'://'+host+':'+link.getAttribute('data-port')+(link.dataset.path||'/')});
}
/* One delegated listener for the whole app: render() replaces the switcher
   every poll, and per-render document listeners would accumulate. */
document.addEventListener('click',()=>{const box=document.querySelector('#nav-switch');if(!box)return;box.classList.remove('open');box.querySelector('button')?.setAttribute('aria-expanded','false')});
document.addEventListener('keydown',event=>{if(event.key!=='Escape')return;const box=document.querySelector('#nav-switch');if(!box)return;box.classList.remove('open');box.querySelector('button')?.setAttribute('aria-expanded','false')});

function auth(){
 clearInterval(pollTimer);
 const mode=new URL(location.href).searchParams.get('mode')==='register'?'register':new URL(location.href).searchParams.get('mode')==='reset'?'reset':'signin';
 document.body.classList.add('auth-mode');document.body.classList.remove('app-mode');
 app.innerHTML=`<div class="auth">
  <header class="auth-head">
    <div class="auth-head-left">
      <span class="mark">${icon('chart')}</span>
      <div class="auth-brand"><strong>Trade Copier Engine</strong></div>
      <div class="nav-switch" id="nav-switch">
        <button type="button" aria-haspopup="true" aria-expanded="false" aria-controls="nav-menu">Navigation
          <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div class="menu" id="nav-menu" role="menu" aria-label="Products">
          <a role="menuitem" href="https://dashboard.gimmholding.com/dashboard" data-port="3000" data-path="/dashboard"><i></i>Master Trading Dashboard</a>
          <a role="menuitem" href="https://quant-engine.gimmholding.com/" data-port="8100" data-path="/"><i></i>Quant Engine</a>
          <span class="current" role="menuitem" aria-current="page"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>Trade Copier Engine</span>
        </div>
      </div>
    </div>
  </header>
  <div class="auth-body">
    <section class="auth-visual">
      <div class="auth-company"><strong>Trade Copier Engine</strong></div>
    </section>
    <form class="auth-form" id="auth-form">
      <h1>${mode==='register'?(session.setupRequired?'Create the owner account.':'Create account.'):mode==='reset'?'Reset password.':'There is no time left.'}</h1>
      ${mode==='register'?`<label for="username">Username</label><input id="username" name="username" autocomplete="username" maxlength="64" required placeholder="Tristan Gimm">
      <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" maxlength="254" required placeholder="you@example.com">`:''}
      ${mode==='signin'?`<label for="username">Username or email</label><input id="username" name="username" autocomplete="username" maxlength="254" required placeholder="Tristan Gimm">`:''}
      ${mode==='reset'?`<label for="username">Username or email</label><input id="username" name="username" autocomplete="username" maxlength="254" required placeholder="Tristan Gimm">`:''}
      <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="${mode==='signin'?'current-password':'new-password'}" minlength="${mode==='signin'?1:12}" maxlength="512" required>
      ${mode==='register'||mode==='reset'?'<label for="setupToken">Setup token</label><input id="setupToken" name="setupToken" type="password" autocomplete="off" required placeholder="From the server configuration">':''}
      <div class="error" id="auth-error" role="alert"></div>
      <button class="primary" type="submit">${mode==='register'?'Create account':mode==='reset'?'Set password':'Sign in'} ${icon('arrow')}</button>
      <div class="auth-foot">
        <a href="/app?mode=reset">Forgot password?</a>
        ${mode==='signin'?'<a href="/app?mode=register">Create account</a>':'<a href="/app?mode=signin">Back to sign in</a>'}
      </div>
    </form>
  </div></div>`;
 navDropdown();
 document.querySelector('#auth-form').onsubmit=async event=>{
  event.preventDefault();const button=event.target.querySelector('button');button.disabled=true;
  const payload=Object.fromEntries(new FormData(event.target));
  try{
   if(mode==='register'){await api('register',payload);}
   else if(mode==='reset'){await api('reset',payload);}
   else{await api('login',payload);}
   history.replaceState(null,'','/app');await start()}
  catch(error){document.querySelector('#auth-error').textContent=error.message}finally{button.disabled=false}
 };
}
function bottomNavigation(){
 const tabs=[['overview','grid','Home'],['accounts','accounts','Accounts'],['rules','copy','Copier'],['trades','journal','Journal']];
 return `<nav class="tab-bar" aria-label="App navigation">${tabs.map(([id,name,label])=>`<button class="tab ${page===id?'active':''}" data-page="${id}" ${page===id?'aria-current="page"':''}>${icon(name)}<span>${label}</span></button>`).join('')}<button class="tab ${['analytics','activity','settings'].includes(page)?'active':''}" id="more-button" aria-haspopup="menu" aria-expanded="false">${icon('menu')}<span>More</span></button><button class="more-backdrop" aria-label="Close menu" hidden></button><div class="more-sheet" role="menu" aria-label="More pages" hidden>${nav.slice(4).map(([id,name,label])=>`<button role="menuitem" class="menu-item ${page===id?'selected':''}" data-page="${id}">${icon(name)}<span>${label}</span>${page===id?icon('check'):''}</button>`).join('')}<div class="menu-divider"></div><button role="menuitem" class="menu-item" data-logout>${icon('logout')}<span>Sign out</span></button></div></nav>`;
}
function closeMore(){const sheet=document.querySelector('.more-sheet'),backdrop=document.querySelector('.more-backdrop'),button=document.querySelector('#more-button');if(sheet)sheet.hidden=true;if(backdrop)backdrop.hidden=true;button?.setAttribute('aria-expanded','false')}
function navigate(next){closeMore();page=next;const url=new URL(location.href);url.searchParams.set('view',next);history.replaceState({},'',url.pathname+url.search);render();window.scrollTo({top:0})}
function connected(){return state.brokerConnected&&!state.engine.stale&&Date.now()-lastFetched<12000&&navigator.onLine!==false}
function updateConnection(){const b=document.querySelector('#connection-status');if(b){b.classList.toggle('off',!connected());b.innerHTML='<i class="dot '+(connected()?'':'gray')+'"></i> '+(connected()?'Connected':'Not connected')}}
setInterval(updateConnection,1000);window.addEventListener('offline',()=>{lastFetched=0;updateConnection()});
function render(){
 if(!session.authenticated)return;
 document.body.classList.remove('auth-mode');document.body.classList.add('app-mode');
 const current=nav.find(n=>n[0]===page);const heading={overview:'Overview',accounts:'Trading Accounts',rules:'Copy Engine',trades:'Trade Journal',analytics:'Analytics',activity:'Activity Log',settings:'Settings'}[page];
 app.innerHTML=`<div class="shell"><aside class="sidebar"><div class="brand"><span class="mark">${icon('chart')}</span><div>TRADE COPIER <b>/</b><small>ENGINE</small></div></div><div class="workspace-card"><span class="avatar">TG</span><div><p>Trade Copier Engine</p></div><span class="muted" style="margin-left:auto">${icon('shield')}</span></div><div class="nav-label">NAVIGATION</div><nav aria-label="Main navigation">${nav.map(([id,name,label])=>`<button class="nav ${page===id?'active':''}" data-page="${id}" ${page===id?'aria-current="page"':''}>${icon(name)}${label}</button>`).join('')}</nav><div class="sidebar-bottom"><div class="connection-card"><span class="status"><i class="dot ${connected()?'':'gray'}"></i><strong>${connected()?'Your accounts. Connected.':'Your strategy. Ready to connect.'}</strong></span><p>${connected()?'cTrader provides confirmed account data. You control your copy rules.':'Connect your private master and slaves through cTrader.'}</p><button class="quiet" data-page="settings">Open connections ${icon('arrow')}</button></div><div class="profile"><span class="avatar">TG</span><div><p>${esc(session.username||'Tristan Gimm')}</p></div><button class="quiet" data-logout aria-label="Sign out">${icon('logout')}</button></div></div></aside><div class="workspace"><header class="topbar"><div class="breadcrumbs"><button class="mobile-menu" id="mobile-menu" aria-label="Open navigation">${icon('menu')}</button><div class="nav-switch" id="nav-switch"><button type="button" aria-haspopup="true" aria-expanded="false" aria-controls="nav-menu">Navigation<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button><div class="menu" id="nav-menu" role="menu" aria-label="Products"><a role="menuitem" href="https://dashboard.gimmholding.com/dashboard" data-port="3000" data-path="/dashboard"><i></i>Master Trading Dashboard</a><a role="menuitem" href="https://quant-engine.gimmholding.com/" data-port="8100" data-path="/"><i></i>Quant Engine</a><span class="current" role="menuitem" aria-current="page"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>Trade Copier Engine</span></div></div>${icon('grid')}<span>${current[2]}</span></div><div class="top-actions"><button id="connection-status" class="status-pill ${connected()?'':'off'}"><i class="dot ${connected()?'':'gray'}" style="display:inline-block;margin-right:5px"></i>${connected()?'Connected':'Not connected'}</button><button id="emergency" class="panic" title="Close all copied positions">${icon('shield')} Emergency stop</button><span class="timezone">${icon('clock')} &nbsp; Europe/Berlin</span><button class="mobile-menu" data-logout aria-label="Sign out">${icon('logout')}</button></div></header><main class="content"><div class="heading"><div><h1>${heading}</h1></div><div class="actions"><button id="refresh">${icon('refresh')} Refresh</button>${['overview','accounts','settings'].includes(page)?`<button class="primary" id="connect">${icon('link')} Connect cTrader</button>`:''}${page==='rules'?`<button id="pause" class="${state.paused?'primary':''}">${icon(state.paused?'play':'pause')}${state.paused?'Enable new copies':'Pause new copies'}</button>`:''}${page==='trades'?`<button id="export">${icon('download')} Export CSV</button>`:''}${page==='analytics'?`<button class="primary" data-page="trades">Open journal ${icon('arrow')}</button>`:''}</div></div>${['overview','analytics','trades'].includes(page)?toolbar():''}<div id="live-notice">${notice()}</div>${content()}<footer class="footer"><span>TRADE COPIER ENGINE</span><span>${esc(catalog().map(x=>x.display||x.key).join(' · ')||'MULTI-INSTRUMENT')} · ${esc(currency)} · Europe/Berlin</span></footer></main></div>${bottomNavigation()}</div>`;
 bind();
 navDropdown();
}
function toolbar(){
 const currencies=[...new Set(state.accounts.map(a=>a.currency).filter(Boolean))];if(!currencies.length)currencies.push('USD');
 return `<div class="toolbar"><div class="filters"><span class="filter-label">Account</span><select id="account-filter" aria-label="Select account"><option value="all">All accounts</option>${state.accounts.map(a=>`<option value="${esc(a.id)}" ${accountFilter===a.id?'selected':''}>${esc(a.name)}</option>`).join('')}</select><select id="currency-filter" aria-label="Select account currency">${currencies.map(c=>`<option ${currency===c?'selected':''}>${esc(c)}</option>`).join('')}</select><div class="segmented" aria-label="Period">${[['today','Today'],['30','30D'],['90','90D'],['365','1Y'],['all','All time']].map(([id,label])=>`<button data-period="${id}" class="${period===id?'active':''}" aria-pressed="${period===id}">${label}</button>`).join('')}</div></div><span class="sync-label">${icon('refresh')} ${lastFetched?'Last refresh: '+new Date(lastFetched).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}):'Waiting for data'}</span></div>`;
}
function notice(){
 if(state.safety?.latched)return `<div class="notice safety-notice"><span><strong>Safety stop active · new copies blocked</strong><br>${state.safety.liquidations.map(x=>esc(state.accounts.find(a=>a.id===x.account_id)?.name||x.account_id)+': '+esc(x.status==='flat'?'Broker confirmed: no positions or orders':x.status)+(x.error?' · '+esc(x.error):'')).join('<br>')}<br>Reason: ${[...new Set(state.safety.liquidations.map(x=>esc(x.reason)))].join(' · ')}</span><button id="reset-safety">Reset safety stop</button></div>`;
 if(!state.configured)return `<div class="notice">${icon('info')}<span>Connect your workspace: add your cTrader client ID, client secret and encryption key to the server configuration, then authorize your accounts here.</span><button data-page="settings">View setup ${icon('arrow')}</button></div>`;
 if(state.engine.error||state.engine.oauth_error)return `<div class="notice warning">${icon('info')}<span>${esc(state.engine.error||state.engine.oauth_error)}</span></div>`;
 if(state.engine.stale&&state.accounts.length)return `<div class="notice warning">${icon('wifi')}<span>The copy engine is not reporting a current status. Account data may be outdated.</span></div>`;
 if(state.paused&&state.accounts.length)return `<div class="notice">${icon('pause')}<span>New copies are paused. Existing linked positions remain synchronized with your master.</span><button data-page="rules">Open Copy Engine ${icon('arrow')}</button></div>`;
 return '';
}
function selectedAccounts(){return state.accounts.filter(a=>(accountFilter==='all'||a.id===accountFilter)&&a.currency===currency)}
function sumKnown(accounts,key){return !accounts.length||accounts.some(a=>a[key]==null)?null:accounts.reduce((sum,a)=>sum+a[key],0)}
function metric(label,value,sub,name='trend',className=''){return `<section class="card stat"><div class="stat-label">${label}${icon(name)}</div><div class="number ${className}">${value}</div><small>${sub}</small></section>`}
function periodCutoff(){
 if(period==='all')return 0;
 if(period==='today'){
  // Locate Berlin midnight, including its current daylight-saving offset.
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(Date.now()).map(p=>[p.type,p.value]));
  const local=Date.UTC(+parts.year,+parts.month-1,+parts.day,+parts.hour,+parts.minute,+parts.second);
  const midnight=Date.UTC(+parts.year,+parts.month-1,+parts.day);
  // Recalculate the offset at midnight for DST change days.
  const probe=midnight-(local-Math.floor(Date.now()/1000)*1000);
  const at=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',timeZoneName:'longOffset'}).formatToParts(probe).find(p=>p.type==='timeZoneName').value;
  const match=at.match(/GMT([+-])(\d{2}):(\d{2})/);
  return midnight-(match?(match[1]==='+'?1:-1)*(+match[2]*60 + +match[3])*60000:0);
 }
 return Date.now()-Number(period)*86400000;
}
function portfolioReturn(accounts){
 const values=accounts.map(a=>a.performance?.[period]);
 if(!values.length||values.some(v=>!v))return {net:null,percent:null};
 const net=values.reduce((s,v)=>s+v.net,0),capital=values.reduce((s,v)=>s+v.capital,0);
 return {net,percent:capital>0?net/capital*100:null};
}
function portfolioStats(){const accounts=selectedAccounts(),result=portfolioReturn(accounts),pnl=sumKnown(accounts,'unrealized');const label=period==='all'?'Profit since connection':period==='today'?"Today's profit":'Period profit';return `<div class="stats">${metric('Total portfolio equity',money(sumKnown(accounts,'equity')),'All selected accounts · '+esc(currency),'accounts')}${metric(label,signed(result.net),`${result.percent>0?'+':''}${pct(result.percent)} · realized + change in open P&L`,'trend',tone(result.net))}${metric('Open net P&L',signed(pnl),'Current result · account currency','trend',tone(pnl))}${metric('Synchronized accounts',state.accounts.filter(a=>a.status==='connected'&&!state.engine.stale).length+' <span class="muted" style="font-size:17px">/ '+state.accounts.length+'</span>','Overlord → master → all configured slaves','copy')}</div>`}

function onboarding(){return `<div class="setup-steps">${[['1','Connect your cTrader access','Authorize the Overlord source, relay master and destination accounts through cTrader. Access tokens are encrypted and stored on your server.'],['2','Build the copy chain','Copy Overlord trades to one relay master, then fan out confirmed master orders to as many enabled slaves as your infrastructure supports.'],['3','Synchronize your strategy','Gold, NAS100 and each account\'s broker symbols flow through the configured chain with SL, TP, partial closes and full closes.']].map(([n,title,text])=>`<section class="card step"><span class="step-num">${n}</span><div><h3>${title}</h3><p>${text}</p></div></section>`).join('')}</div>`}
function empty(title,text,name='chart',compact=false){return `<div class="empty ${compact?'compact':''}">${icon(name)}<h3>${title}</h3><p>${text}</p></div>`}
function equityChart(){
 const accounts=selectedAccounts();const cutoff=periodCutoff();
 const buckets=new Map();
 for(const sample of state.equity){if(!accounts.some(a=>a.id===sample.account_id)||sample.timestamp<cutoff)continue;const bucket=Math.floor(sample.timestamp/60000)*60000;if(!buckets.has(bucket))buckets.set(bucket,new Map());buckets.get(bucket).set(sample.account_id,sample.equity)}
 const points=[...buckets].filter(([,values])=>values.size===accounts.length&&accounts.length).map(([time,values])=>({time,value:[...values.values()].reduce((s,n)=>s+n,0)})).sort((a,b)=>a.time-b.time);
 let plot=empty('Your equity over time.','Actual equity is recorded continuously once your accounts are connected.');
 if(points.length>1){
  const values=points.map(p=>p.value),min=Math.min(...values),max=Math.max(...values),range=max-min||1;
  const stride=Math.max(1,Math.floor(points.length/250));const displayed=points.filter((_,i)=>i%stride===0||i===points.length-1);
  const path=displayed.map(p=>`${((p.time-points[0].time)/(points.at(-1).time-points[0].time)*600).toFixed(2)},${(180-(p.value-min)/range*150).toFixed(2)}`).join(' ');
  plot=`<div class="chart"><svg viewBox="0 0 600 200" preserveAspectRatio="none" role="img" aria-label="Recorded account equity"><defs><linearGradient id="equity-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8b7afa" stop-opacity=".22"/><stop offset="1" stop-color="#8b7afa" stop-opacity="0"/></linearGradient></defs>${[30,80,130,180].map(y=>`<line x1="0" x2="600" y1="${y}" y2="${y}" stroke="#282b38" stroke-dasharray="3 5"/>`).join('')}<polygon points="0,200 ${path} 600,200" fill="url(#equity-fill)"/><polyline points="${path}" fill="none" stroke="#a899ff" stroke-width="2" vector-effect="non-scaling-stroke"/></svg></div><div class="chart-axis"><span>${dateTime(points[0].time)}</span><span>Equity · ${esc(currency)}</span><span>${dateTime(points.at(-1).time)}</span></div>`;
 }else if(points.length===1)plot=empty('Recording is underway.','The first data point is saved. The chart appears as more complete account snapshots arrive.');
 return `<section class="card"><div class="card-head"><div><h2>Portfolio equity</h2><p>Selected accounts · ${esc(currency)} · selected period</p></div>${icon('trend')}</div><div class="chart-summary"><strong>${money(sumKnown(accounts,'equity'))}</strong><small>Combined equity across selected accounts</small></div>${plot}</section>`;
}
function allocation(){const accounts=selectedAccounts();const real=sumKnown(accounts.filter(a=>a.kind==='real'),'equity');const sim=sumKnown(accounts.filter(a=>a.kind==='simulated'),'equity');const total=(real||0)+(sim||0);const ratio=total>0?Math.max(0,Math.min(100,(real||0)/total*100)):0;return `<section class="card"><div class="card-head"><div><h2>Capital allocation</h2><p>Own funds and prop capital</p></div>${icon('accounts')}</div><div class="allocation"><div class="ring" style="${total>0?'background:conic-gradient(var(--purple) 0 '+ratio+'%,#515b89 '+ratio+'% 100%)':''}"><div><strong>${accounts.length}</strong><small>ACCOUNTS · ${esc(currency)}</small></div></div><div class="legends"><div class="legend-row"><span><i></i>Real capital</span><b>${money(real)}</b></div><div class="legend-row"><span><i style="background:#64729f"></i>Simulated capital</span><b>${money(sim)}</b></div><div class="legend-row"><span class="muted">Other currencies</span><span>Select separately</span></div></div></div></section>`}
function goalRow(g,a){
 const pct=Math.max(0,Math.min(100,Number(g.pct)||0)),earned=g.earned,remaining=g.remaining==null?null:Math.max(0,g.remaining);
 const range=g.reference==null?'Starting balance missing':'Start '+money(g.reference,a.currency)+' → target '+money(g.reference+g.target,a.currency);
 return `<div class="goal-budget ${g.achieved?'goal-reached':''}"><div class="toggle-row"><strong>${esc(g.label)}</strong><span class="goal-badge">${g.achieved?'GOAL REACHED':'IN PROGRESS'}</span></div><div class="loss-value ${tone(earned)}">${earned==null?'—':signed(earned,a.currency)} <small>of +${money(g.target,a.currency)}</small></div><div class="goal-track" role="progressbar" aria-label="${esc(g.label)}: progress to profit target" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><i style="width:${pct.toFixed(1)}%"></i></div><small>${range}${remaining!=null&&!g.achieved?' · '+money(remaining,a.currency)+' to go':''} · ${number(pct,0)}%</small></div>`;
}
function riskSummary(a){
 const r=a.risk;
 if(!r)return '<small class="muted">Loss limits not configured · display only</small>';
 const goals=(r.goals||[]).map(g=>goalRow(g,a)).join('');
 const budgets=r.config?[['Max Loss',r.total],['Daily Loss',r.daily]].map(([label,b])=>{
  const level=b?(b.level||(b.breached?'breached':b.warning?'danger':b.used_pct>=50?'watch':'safe')):'safe';
  const danger=!!b&&(level==='danger'||level==='breached');
  const status=b?(danger?(b.breached?'WARNING! Limit reached':'WARNING! Low headroom'):level==='watch'?number(b.used_pct,0)+'% used':''):'';
  return `<div class="loss-budget level-${level} ${danger?'loss-warning':''}"><div class="toggle-row"><strong>${label}</strong><span>${status}</span></div><div class="loss-value">${b?money(b.remaining,a.currency):'—'} <small>remaining</small></div><div class="loss-track" role="progressbar" aria-label="${label}: used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(b?.used_pct||0)}"><i style="width:${Math.max(0,Math.min(100,b?.used_pct||0)).toFixed(1)}%"></i></div><small>${b?'Equity floor '+money(b.floor,a.currency)+' · Budget '+money(b.limit,a.currency)+' · '+number(b.used_pct,0)+'% used':'Limit or daily reference missing'}</small></div>`;
 }).join(''):'';
 const note=r.config?`<small class="muted">${r.stale?'Data is stale — display is not current. ':''}Warnings only · no automatic action. Daily reset at 00:00 Europe/Berlin.${r.day?'<br>Daily reference '+money(r.day.balance,a.currency)+' ('+(r.day.source==='manual'?'manually confirmed':'first snapshot of the day — please verify')+')':'<br>Daily reference missing — please enter it.'}</small>`:'<small class="muted">Loss limits not configured · display only</small>';
 return `<div class="loss-budgets">${budgets}${note}${goals?`<div class="goal-heading"><span>Profit goals</span><small>green = progress toward the next phase</small></div>${goals}`:''}</div>`;
}
function riskCompact(a){if(a.role!=='slave')return '—';const r=a.risk;if(!r)return 'Not configured';return [['Overall',r.total],['Daily',r.daily]].map(([label,b])=>`<div class="${b?.warning?'negative':''}">${label}: ${b?money(b.remaining,a.currency):'—'}${b?.warning?' · WARNING!':''}</div>`).join('')}
function updateRiskPanels(){const noticeNode=document.querySelector('#live-notice');if(noticeNode){const html=notice();if(noticeNode.innerHTML!==html){noticeNode.innerHTML=html;noticeNode.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>navigate(b.dataset.page));bindSafetyReset()}}const mappings=document.querySelector('#mapping-status');if(mappings){mappings.outerHTML=mappingTable();bindResync()}const pause=document.querySelector('#pause');if(pause){pause.classList.toggle('primary',state.paused);pause.innerHTML=icon(state.paused?'play':'pause')+(state.paused?'Enable new copies':'Pause new copies')}document.querySelectorAll('[data-risk-compact]').forEach(n=>{const a=state.accounts.find(a=>a.id===n.dataset.riskCompact);if(a)n.innerHTML=riskCompact(a)});document.querySelectorAll('[data-risk-panel]').forEach(n=>{const a=state.accounts.find(a=>a.id===n.dataset.riskPanel);if(a)n.innerHTML=riskSummary(a)})}
function riskSection(){
 const slaves=state.accounts.filter(a=>a.role==='slave'&&(page==='accounts'||(a.currency===currency&&(accountFilter==='all'||a.id===accountFilter))));
 return slaves.length?`<section class="card settings-block" style="margin-bottom:22px"><h2>Slave loss limits &amp; profit goals</h2><p class="muted">Your limits and profit targets in account currency. Warnings do not change trades or copy rules.</p><div class="rule-grid">${slaves.map(a=>`<article class="loss-account"><div class="toggle-row"><h3>${esc(a.name)} · ${esc(a.currency||'—')}</h3><div class="account-actions"><button data-risk="${esc(a.id)}">Loss limits</button><button data-goals="${esc(a.id)}">Profit goals</button></div></div><div data-risk-panel="${esc(a.id)}">${riskSummary(a)}</div></article>`).join('')}</div></section>`:'';
}
function editRisk(id){const a=state.accounts.find(a=>a.id===id),r=a.risk,c=r?.config||{};modal('Loss limits · '+esc(a.name),'All amounts in '+esc(a.currency||'account currency')+'. Display only: no orders are blocked or closed. Overall floor = initial balance minus Max Loss. Daily floor = start-of-day balance minus Daily Loss. Both are compared with current equity. Check that this matches your provider rules.',`<label>Initial balance<input name="initial_balance" type="number" min="0.01" step="0.01" value="${c.initial_balance??a.balance??''}" required></label><label>Max Loss (amount; blank = disabled)<input name="max_loss" type="number" min="0.01" step="0.01" value="${c.max_loss??''}"></label><label>Max Daily Loss (amount; blank = disabled)<input name="daily_loss" type="number" min="0.01" step="0.01" value="${c.daily_loss??''}"></label><label>Show red warning at remaining budget (%)<input name="warning_pct" type="number" min="1" max="100" value="${c.warning_pct??20}" required></label><label>Start-of-day balance today (optional; verify manually)<input name="day_balance" type="number" min="0.01" step="0.01" value="${r?.day?.balance??''}"></label><p class="muted">Daily reset: 00:00 Europe/Berlin. Without a manual value, the first broker balance snapshot of the day is used. A late start does not provide the historical midnight balance. Account for deposits, withdrawals and different challenge rules in your reference values.</p>`,async values=>{await api('risk',{id,...Object.fromEntries(Object.entries(values).map(([k,v])=>[k,v===''?null:Number(v)]))});toast('Loss warnings saved — no trading action taken.')})}
function editGoals(id){
 const a=state.accounts.find(a=>a.id===id),r=a.risk,existing=(r?.goals||[]);
 const slots=Math.max(3,existing.length),currencyLabel=esc(a.currency||'account currency');
 const rows=Array.from({length:slots},(_,i)=>{
  const g=existing[i];
  return `<fieldset class="goal-edit"><legend>Goal ${i+1}</legend><label>Label<input name="goal_${i}_label" maxlength="40" value="${esc(g?.label||'')}" placeholder="${i===0?'e.g. Verification 1 · Step 1':i===1?'e.g. Eval 2 · Step 2':'Optional further goal'}"></label><div class="detail-grid"><div><label>Profit target (${currencyLabel})<input name="goal_${i}_target" type="number" min="0.01" step="0.01" value="${g?g.target:''}"></label></div><div><label>Starting balance (optional)<input name="goal_${i}_reference" type="number" min="0.01" step="0.01" value="${g&&g.reference_manual?g.reference:''}" placeholder="${g?(g.reference==null?'':g.reference):(i===0&&r?.config?.initial_balance?r.config.initial_balance:'automatic')}"></label></div></div></fieldset>`;
 }).join('');
 modal('Profit goals · '+esc(a.name),'Green progress bars fill from each starting balance to its profit target. The next goal starts at the previous goal\'s target balance. Leave label and target empty to remove a goal. Display only: goals never block or close trades.',rows,async values=>{
  const goals=[];
  for(let i=0;i<slots;i++){
   const label=String(values['goal_'+i+'_label']||'').trim(),target=String(values['goal_'+i+'_target']||'').trim(),reference=String(values['goal_'+i+'_reference']||'').trim();
   if(!label&&!target)continue;
   if(!label||!target)throw new Error('Goal '+(i+1)+' needs both a label and a profit target.');
   goals.push({label,target:Number(target),reference:reference===''?null:Number(reference)});
  }
  await api('goals',{id,goals});toast('Profit goals saved.');
 },'Save goals');
}
function accountsTable(){return `<section class="card"><div class="card-head"><div><h2>Trading accounts <span class="badge neutral">${state.accounts.length}</span></h2><p>Confirmed broker data · currencies are kept separate</p></div><button id="add" ${state.discovered.length?'':'disabled'}>${icon('plus')} Add account</button></div>${state.accounts.length?`<div class="table-wrap"><table><thead><tr><th>ACCOUNT</th><th>ROLE</th><th>EQUITY</th><th>OPEN P&L</th><th>LOTS</th><th>STATUS</th><th>LOSS HEADROOM</th><th>SETTINGS</th></tr></thead><tbody>${state.accounts.map(a=>`<tr><td><div class="account-name"><span class="account-icon">${a.provider==='FTMO'?'F':'P'}</span><div><strong>${esc(a.name)}</strong><small>${esc(a.provider)} · #${esc(a.broker_id)} · ${a.kind==='real'?'Real':'Simulated'}${a.environment==='demo'?' · Broker-Demo':''}</small></div></div></td><td><span class="badge ${a.role==='master'?'':'neutral'}">${a.role==='master'?'MASTER RELAY':a.role==='overlord'?'OVERLORD':'SLAVE'}</span></td><td>${money(a.equity,a.currency)}</td><td class="${tone(a.unrealized)}">${signed(a.unrealized,a.currency)}</td><td>${a.role==='overlord'||(a.role==='master'&&!state.accounts.some(x=>x.role==='overlord'))?'—':(a.instruments||[]).map(i=>`${esc(instrumentDisplay(i.instrument))}: ${number(i.lots)}`).join('<br>')||'—'}</td><td><span class="status" title="${esc(a.error||'')} "><i class="dot ${a.status==='connected'&&!state.engine.stale?'':a.status==='error'?'amber':'gray'}"></i>${esc(a.error?'Error: '+a.error:state.engine.stale?'Engine offline':a.status==='connected'?'Connected':a.status==='pending'?'Connecting':'Disconnected')}</span></td><td data-risk-compact="${esc(a.id)}">${riskCompact(a)}</td><td><div class="account-actions">${a.role==='slave'?`<button data-risk="${esc(a.id)}">Loss limits</button>`:''}<button class="table-button" data-edit-account="${esc(a.id)}" aria-label="${esc(a.name)} edit">${icon('settings')}</button><button class="danger" data-remove-account="${esc(a.id)}" ${state.removals?.some(r=>r.account_id===a.id&&r.status==='queued')?'disabled':''}>Remove</button></div>${state.removals?.some(r=>r.account_id===a.id&&r.status==='queued')?'<small style="display:block">Checking broker…</small>':''}${state.removals?.find(r=>r.account_id===a.id)?.error?`<small class="negative" style="display:block;white-space:normal;max-width:240px">${esc(state.removals.find(r=>r.account_id===a.id).error)}</small>`:''}</td></tr>`).join('')}</tbody></table></div>`:empty('Your accounts start here.','Connect cTrader, then assign your master and slaves.','accounts')}</section>`}
function feed(all=false){const entries=all?state.audit:state.audit.slice(0,4);return `<section class="card"><div class="card-head"><h2>${all?'Activity log':'Recent activity'}</h2>${all?'<span class="badge neutral">EUROPE / BERLIN</span>':'<button class="quiet" data-page="activity">View all '+icon('arrow')+'</button>'}</div>${entries.length?'<div class="feed">'+entries.map(a=>`<div class="feed-row"><span class="feed-icon">${icon('check')}</span><div><p>${esc(a.event)}</p><small>${dateTime(Date.parse(a.created.replace(' ','T')+'Z'))}</small></div></div>`).join('')+'</div>':empty('Every action, recorded.','Connections, rule changes and copy events appear here.','clock',true)}</section>`}
function engineHealth(){const latencies=state.mappings.map(m=>m.latency_ms).filter(Number.isFinite).sort((a,b)=>a-b);const p95=latencies.length?latencies[Math.ceil(latencies.length*.95)-1]:null;return `<section class="card"><div class="card-head"><h2>Engine health</h2><span class="badge ${state.engine.stale?'neutral':'green'}">${state.engine.stale?'OFFLINE':'RUNNING'}</span></div>${[['Copy readiness',connected()?'Connected':'Not connected'],['New copies',state.paused?'Paused':'Active'],['SL / TP','Master prices unless manually overridden'],['Order-Roundtrip p95',p95==null?'—':number(p95,0)+' ms'],['Open discrepancies',String(state.mappings.filter(m=>m.error).length)]].map(([label,value])=>`<div class="health-row"><span class="muted">${label}</span><span>${esc(value)}</span></div>`).join('')}<div class="scroll-note">Roundtrip: send to broker confirmation. This is not an end-to-end latency measurement.</div></section>`}
function instrumentRuleRows(a){
 const items=a.instruments||[];
 if(!items.length)return `<p class="error">No broker symbols configured. Open account settings and add at least one instrument.</p>`;
 return items.map(i=>{const d=instrumentDisplay(i.instrument);return `<div class="instrument-rule"><div class="toggle-row"><strong>${esc(d)}</strong><small>${esc(i.symbol_name)}${i.symbol_id?' · #'+i.symbol_id:''}</small></div><label for="lots-${esc(a.id)}-${esc(i.instrument)}">Lots per copied ${esc(d)} entry</label><input id="lots-${esc(a.id)}-${esc(i.instrument)}" data-instrument="${esc(i.instrument)}" data-field="lots" type="number" min="0.01" max="100" step="0.01" value="${i.lots}" required><label class="switch-label"><input type="checkbox" data-instrument="${esc(i.instrument)}" data-field="enabled" ${i.enabled?'checked':''}> Copy ${esc(d)} entries</label></div>`}).join('');
}
function ruleCards(){
 const overlord=state.accounts.find(a=>a.role==='overlord'),master=state.accounts.find(a=>a.role==='master'),slaves=state.accounts.filter(a=>a.role==='slave'),targets=[...(overlord&&master?[master]:[]),...slaves];
 const route=overlord?`${esc(overlord.name)} → ${master?esc(master.name):'master not assigned'} → ${slaves.length} slaves`:master?`${esc(master.name)} → ${slaves.length} slaves`:`No source assigned yet`;
 return `<section class="card settings-block" style="margin-bottom:20px"><div class="toggle-row"><span class="badge ${state.paused?'neutral':'green'}">${state.paused?'NEW COPIES PAUSED':'NEW COPIES ACTIVE'}</span>${icon('copy')}</div><h2 style="margin-top:17px">${route}</h2><p class="muted">${overlord?'Overlord entries go to the relay master first. The master account then fans out its confirmed orders to enabled slaves.':'The master is the source for enabled slaves. Add an Overlord account to insert a relay stage before the master.'} Each account maps every instrument to its own broker symbol (for example NAS100 on Pepperstone and US100.cash on FTMO). Every destination has its own fixed lot size per instrument. Entries are copied immediately; SL, TP, partial closes and closes follow the upstream account. Without a stop loss the configured protection deadline applies.</p></section>${targets.length?`<div class="rule-grid">${targets.map(a=>{const relay=a.role==='master';return `<form class="card rule-card" data-rule="${esc(a.id)}"><div class="toggle-row"><span class="badge neutral">${relay?'MASTER RELAY':'SLAVE'} · ${esc(a.provider)}</span><span class="status"><i class="dot ${a.status==='connected'?'':'gray'}"></i>${esc(a.status)}</span></div><h2>${esc(a.name)}</h2><small>${relay?'Overlord → Master · fixed relay size':`Master → ${(a.instruments||[]).map(i=>instrumentDisplay(i.instrument)).join(' · ')||'no symbols configured'}`}</small>${instrumentRuleRows(a)}<label class="switch-label"><input type="checkbox" name="enabled" ${a.enabled?'checked':''}> ${relay?'Copy Overlord entries to this master':'Copy master entries to this slave'}</label><div class="rule-info">${['SL / TP follow the upstream account unless manually overridden','Mirror full closes','Proportional partial closes, rounded to broker volume steps','Mirror limit / stop / stop-limit orders, changes and cancellations'].map(x=>icon('check')+x).join('<br>')}</div>${a.error?`<p class="error">${esc(a.error)}</p>`:''}${relay?'':`<div data-risk-panel="${esc(a.id)}">${riskSummary(a)}</div><button type="button" data-risk="${esc(a.id)}">Configure loss limits</button><button type="button" data-goals="${esc(a.id)}">Profit goals</button>`}<button type="submit" class="primary">Save rule ${icon('check')}</button><small style="display:block;margin-top:12px;line-height:1.8">Lot changes apply to new copies. Existing positions keep their original size.</small></form>`}).join('')}</div>`:empty('Set up your copy chain.','Add a master and at least one slave; an Overlord source is optional.','copy')}${mappingTable()}`;
}
function mappingTable(){return `<section id="mapping-status" class="card" style="margin-top:22px"><div class="card-head"><div><h2>Position synchronisation</h2><p>Every copy keeps its unique position mapping</p></div>${icon('shield')}</div>${state.mappings.length?`<div class="table-wrap"><table><thead><tr><th>MASTER-POSITION</th><th>SLAVE</th><th>SLAVE-POSITION</th><th>STATUS</th><th>DETAIL</th></tr></thead><tbody>${state.mappings.map(m=>`<tr><td>#${m.master_position}</td><td>${esc(state.accounts.find(a=>a.id===m.slave_account)?.name||m.slave_account)}</td><td>${m.slave_position?'#'+m.slave_position:'—'}</td><td><span class="badge ${m.status==='active'?'green':m.status==='uncertain'?'amber':'neutral'}">${esc(m.status)}</span></td><td style="white-space:normal;min-width:220px">${esc(m.error||((m.sl_override||m.tp_override)?'Manual override: '+[m.sl_override?'SL':'',m.tp_override?'TP':''].filter(Boolean).join(' / '):'Synchronized'))}${m.status==='active'&&(m.sl_override||m.tp_override)?`<br><button data-resync="${esc(m.id)}">Restore master SL/TP</button>`:''}</td></tr>`).join('')}</tbody></table></div>`:empty('No copied positions yet.','After activation, new confirmed master entries and their slaves appear here.','copy',true)}</section>`}
function tradesView(){
 const accounts=selectedAccounts();const positions=state.positions.filter(p=>accounts.some(a=>a.id===p.account_id&&symbolRow(a,p.symbol_id)));const trades=filteredTrades();
 return `<section class="card"><div class="card-head"><div><h2>Open positions</h2><p>Current confirmed positions across configured instruments</p></div><span class="badge neutral">${positions.length} OPEN</span></div>${positions.length?`<div class="table-wrap"><table><thead><tr><th>INSTRUMENT</th><th>ACCOUNT</th><th>SIDE</th><th>VOLUME</th><th>ENTRY</th><th>SL</th><th>TP</th><th>NET P&L</th></tr></thead><tbody>${positions.map(p=>{const a=accounts.find(a=>a.id===p.account_id);const sym=symbolRow(a,p.symbol_id);return `<tr><td><strong>${esc(sym?instrumentDisplay(sym.instrument):'—')}</strong><br><small>${esc(sym?.symbol_name||'')} · #${p.position_id}</small></td><td>${esc(a.name)}</td><td><span class="badge ${p.side===1?'green':'red'}">${p.side===1?'BUY':'SELL'}</span></td><td>${number(p.volume/100,2)} Units</td><td>${number(p.price)}</td><td>${number(p.sl)}</td><td>${number(p.tp)}</td><td class="${tone(p.pnl)}">${signed(p.pnl,a.currency)}</td></tr>`}).join('')}</tbody></table></div>`:empty('No open positions.','Configured instrument positions on connected accounts appear here.','journal')}</section><section class="card" style="margin-top:22px"><div class="card-head"><div><h2>Closed trades</h2><p>Closing deals grouped by position · selected period</p></div><span class="badge neutral">${trades.length} CLOSED</span></div>${trades.length?`<div class="table-wrap"><table><thead><tr><th>TIME</th><th>ACCOUNT</th><th>POSITION</th><th>CLOSING DEALS</th><th>NET P&L</th></tr></thead><tbody>${trades.slice().reverse().slice(0,200).map(t=>`<tr><td>${dateTime(t.timestamp)}</td><td>${esc(accounts.find(a=>a.id===t.account_id)?.name)}</td><td>#${t.position_id}</td><td>${t.count}</td><td class="${tone(t.net)}">${signed(t.net)}</td></tr>`).join('')}</tbody></table></div>`:empty('Your journal is waiting for real trades.','Confirmed historical executions are imported after connecting an account.','journal')}<div class="scroll-note">History import starts with the last 90 days and continues incrementally. Deposits and transfers are not trading profit. Period filters cover imported data only.</div></section>`;
}
function filteredTrades(){
 const accounts=selectedAccounts(),cutoff=periodCutoff();
 const grouped=new Map();
 for(const deal of state.deals){
  if(!deal.is_close||deal.net==null||!accounts.some(a=>a.id===deal.account_id&&symbolRow(a,deal.symbol_id)))continue;
  if(state.positions.some(p=>p.account_id===deal.account_id&&p.position_id===deal.position_id&&p.status==='open'))continue;
  const key=deal.account_id+':'+deal.position_id;
  if(!grouped.has(key))grouped.set(key,{account_id:deal.account_id,position_id:deal.position_id,net:0,timestamp:0,count:0});
  const trade=grouped.get(key);trade.net+=deal.net;trade.timestamp=Math.max(trade.timestamp,deal.timestamp);trade.count++;
 }
 return [...grouped.values()].filter(t=>t.timestamp>=cutoff).sort((a,b)=>a.timestamp-b.timestamp);
}
function analytics(){
 const trades=filteredTrades();const n=trades.length;const wins=trades.filter(t=>t.net>0),losses=trades.filter(t=>t.net<0),breakEven=trades.filter(t=>t.net===0);
 const sum=items=>items.reduce((s,t)=>s+t.net,0);const net=n?sum(trades):null;const winRate=n?wins.length/n*100:null;
 const avgWin=wins.length?sum(wins)/wins.length:null,avgLoss=losses.length?sum(losses)/losses.length:null;
 const factor=losses.length?sum(wins)/Math.abs(sum(losses)):null;const ratio=avgWin!=null&&avgLoss?avgWin/Math.abs(avgLoss):null;
 let running=0,peak=0,maxDD=0,winningStreak=0,losingStreak=0,bestWin=0,bestLoss=0;
 for(const t of trades){running+=t.net;peak=Math.max(peak,running);maxDD=Math.min(maxDD,running-peak);if(t.net>0){winningStreak++;losingStreak=0}else if(t.net<0){losingStreak++;winningStreak=0}else{winningStreak=0;losingStreak=0}bestWin=Math.max(bestWin,winningStreak);bestLoss=Math.max(bestLoss,losingStreak)}
 const profitDisplay=factor==null?(wins.length&&!losses.length?'∞':'—'):number(factor);
 const stats=`<div class="stats five">${metric('Net P&L',signed(net),n?n+' closed trades · excluding transfers':'No closed trades yet','trend',tone(net))}${metric('Trade win rate',pct(winRate),n?wins.length+' wins · '+losses.length+' losses · '+breakEven.length+' break-even':'Calculated from broker executions','target')}${metric('Profit factor',profitDisplay,'Gross profit ÷ absolute gross loss','target')}${metric('Average trade',money(n?net/n:null),'Realized net P&L per position','arrow',tone(n?net/n:null))}${metric('Max drawdown',money(n?maxDD:null),'From cumulative realized P&L','down',n?'negative':'')}</div>`;
 const winLoss=`<div class="analytics-summary"><section class="card ratio"><div class="stat-label">Average win / loss ${icon('spark')}</div><div class="number">${ratio==null?'—':number(ratio)+':1'}</div><div class="split"><div class="positive">${money(avgWin)}<small>Average win</small></div><div class="negative">${money(avgLoss)}<small>Average loss</small></div></div><div class="progress"><span style="width:${ratio==null?0:ratio/(ratio+1)*100}%;background:var(--green)"></span><span style="flex:1;background:${ratio==null?'#292e3a':'var(--red)'}"></span></div></section><section class="card"><div class="card-head"><h2>Current streak</h2>${icon('flame')}</div><div class="streaks"><div class="streak"><span class="streak-circle positive">${n?winningStreak:'—'}</span><div><p>Winning trades</p><small>Current winning streak<br><span class="positive">Best win · ${n?bestWin:'—'}</span></small></div></div><div class="streak"><span class="streak-circle negative">${n?losingStreak:'—'}</span><div><p>Losing trades</p><small>Current losing streak<br><span class="negative">Longest loss · ${n?bestLoss:'—'}</span></small></div></div></div><p class="help-text">Break-even resets the streak · ordered by last close</p></section></div>`;
 const outcomes=`<section class="card outcomes"><div class="card-head"><div><h2>Trade outcomes</h2><p>Every result is part of the process</p></div>${icon('target')}</div><div class="ring" style="${n?'background:conic-gradient(var(--green) 0 '+winRate+'%,var(--red) '+winRate+'% '+((wins.length+losses.length)/n*100)+'%,#697386 0)':''}"><div><strong>${pct(winRate)}</strong><small>WIN RATE</small></div></div><div class="legends">${[['Winning trades',wins.length,'var(--green)'],['Losing trades',losses.length,'var(--red)'],['Break-even trades',breakEven.length,'#697386']].map(([label,value,color])=>`<div class="legend-row"><span><i style="background:${color}"></i>${label}</span><span>${n?value:'—'} &nbsp; <small>${n?pct(value/n*100):'—'}</small></span></div>`).join('')}</div></section>`;
 const quality=`<section class="card"><div class="card-head"><div><h2>Copy execution quality</h2><p>Actual broker confirmations and position states</p></div>${icon('shield')}</div>${qualityMetrics()}</section>`;
 const minis=`<div class="three-grid">${[['Average winning trade',money(avgWin),wins.length+' profitable closed trades','positive','arrow'],['Average losing trade',money(avgLoss),losses.length+' losing closed trades','negative','trend'],['Realized win / loss size',ratio==null?'—':number(ratio)+' : 1','Average win divided by average absolute loss','','spark']].map(([title,value,sub,color,name])=>`<section class="card mini-stat"><span class="feed-icon">${icon(name)}</span><div><p>${title}</p><strong class="${color}">${value}</strong><small>${sub}</small></div></section>`).join('')}</div>`;
 return stats+winLoss+`<div class="analytics-charts">${quality}${outcomes}</div>`+minis+`<section class="card" style="margin-top:22px"><div class="card-head"><div><h2>Performance by account</h2><p>Compare accounts within the same currency · ${esc(currency)}</p></div>${icon('chart')}</div>${selectedAccounts().length?'<div class="metrics-list">'+selectedAccounts().map(a=>{const results=trades.filter(t=>t.account_id===a.id);const total=results.length?sum(results):null;const max=Math.max(1,...selectedAccounts().map(x=>Math.abs(sum(trades.filter(t=>t.account_id===x.id)))));return `<div class="metrics-item"><div class="split"><span>${esc(a.name)} · ${results.length} trades</span><span class="${tone(total)}">${signed(total)}</span></div><div class="progress"><span style="width:${Math.abs(total||0)/max*100}%;background:${total<0?'var(--red)':'var(--green)'}"></span></div></div>`}).join('')+'</div>':empty('Your trades build your performance.','No sample data or invented performance score. Connect your accounts to populate these analytics.','chart',true)}<div class="scroll-note">All time covers imported history, starting with the last 90 days. Metrics use fully closed positions and reported net closing results; open partial positions are excluded. Max Drawdown measures realized P&L drawdown, not intraday equity drawdown.</div></section>`;
}
function qualityMetrics(){const done=state.commands.filter(c=>['confirmed','reconciled'].includes(c.status)).length;const uncertain=state.commands.filter(c=>c.status==='uncertain').length;const failed=state.commands.filter(c=>c.status==='rejected').length;const active=state.mappings.filter(m=>m.status==='active').length;const latency=state.mappings.map(m=>m.latency_ms).filter(Number.isFinite).sort((a,b)=>a-b);return `<div class="metrics-list">${[['Confirmed commands',String(done),state.commands.length?done/state.commands.length*100:0,'var(--purple)'],['Active position mappings',String(active),state.mappings.length?active/state.mappings.length*100:0,'var(--green)'],['Uncertain executions',String(uncertain),state.commands.length?uncertain/state.commands.length*100:0,'var(--amber)'],['Rejected commands',String(failed),state.commands.length?failed/state.commands.length*100:0,'var(--red)']].map(([label,value,width,color])=>`<div class="metrics-item"><div class="split"><span>${label}</span><span>${value}</span></div><div class="progress"><span style="width:${width}%;background:${color}"></span></div></div>`).join('')}<div class="legend-row"><span>Median Order-Roundtrip</span><span>${latency.length?number(latency[Math.floor(latency.length/2)],0)+' ms':'—'}</span></div><small style="font-size:9px;line-height:1.8">Based on the last ${state.commands.length} commands. Uncertain executions are reconciled, never blindly repeated.</small></div>`}
function settingsView(){return `<div class="rule-grid"><section class="card settings-block"><div class="toggle-row"><h2>cTrader Open API</h2>${icon('link')}</div><p class="muted">Status: ${state.configured?'App configured':'App not configured'}</p><p>Register your app in the cTrader Open API portal. Set the client ID and client secret in your server environment. Keep the encryption key on the server as well.</p><p><a class="text-link" href="https://openapi.ctrader.com" target="_blank" rel="noopener noreferrer">cTrader Open API Portal ↗</a></p><p class="muted">Register this redirect URI in your app:</p><p><code>${esc(location.origin+'/ctrader/callback')}</code></p><p class="muted">Access requires trading permission. You can authorize multiple cTrader IDs to support separate Pepperstone and FTMO logins.</p><button class="primary" data-connect ${state.configured?'':'disabled'} style="margin-top:20px">${icon('link')} Authorize accounts</button></section><section class="card settings-block"><p>Administrator: <span class="accent">${esc(session.username||'')}</span></p><p class="muted">Server-side sessions · HttpOnly cookies · CSRF protection · encrypted cTrader tokens</p><p>Domain: <code>copier-engine.gimmholding.com</code></p><button id="change-password" style="margin-top:20px">${icon('shield')} Change password</button></section></div><section class="card" style="margin-top:22px"><div class="card-head"><div><h2>Available cTrader accounts</h2><p>Accounts authorized through cTrader · loaded automatically after connecting</p></div><button id="add" ${state.discovered.length?'':'disabled'}>${icon('plus')} Add account</button></div>${state.discovered.length?`<div class="table-wrap"><table><thead><tr><th>LOGIN</th><th>BROKER</th><th>ENVIRONMENT</th><th>ASSIGNMENT</th></tr></thead><tbody>${state.discovered.map(a=>`<tr><td>#${esc(a.login||a.broker_id)}</td><td>${esc(a.broker||'cTrader')}</td><td>${a.environment==='live'?'Live':'Broker-Demo'}</td><td>${esc(state.accounts.find(x=>x.id===a.id)?.name||'Not assigned')}</td></tr>`).join('')}</tbody></table></div>`:empty('No account authorization yet.','Connect cTrader using the button above, then assign the discovered accounts.','accounts',true)}</section>`}
function exposureStats(){
 const accounts=selectedAccounts(),margin=sumKnown(accounts,'margin'),equity=sumKnown(accounts,'equity');
 const positions=state.positions.filter(p=>accounts.some(a=>a.id===p.account_id&&symbolRow(a,p.symbol_id)));
 const net=accounts.length?positions.reduce((sum,p)=>sum+(p.side===1?1:-1)*p.volume/100,0):null;
 return `<div class="three-grid" style="margin-top:0;margin-bottom:22px">${[['Margin used',money(margin),'Broker margin across all open positions','shield'],['Free margin',money(equity!=null&&margin!=null?equity-margin:null),'Calculated equity minus used margin','accounts'],['Net exposure',net==null?'—':number(net)+' Units','Long minus short across configured instruments','copy']].map(([label,value,sub,name])=>`<section class="card mini-stat"><span class="feed-icon">${icon(name)}</span><div><p>${label}</p><strong>${value}</strong><small>${sub}</small></div></section>`).join('')}</div>`;
}
function content(){
 if(page==='overview')return portfolioStats()+riskSection()+(!state.accounts.length?onboarding():exposureStats())+`<div class="grid-main">${equityChart()}${allocation()}</div>`+accountsTable()+`<div class="bottom-grid">${feed()}${engineHealth()}</div>`;
 if(page==='accounts')return (!state.accounts.length?onboarding():'')+accountsTable()+riskSection()+`<div class="bottom-grid">${engineHealth()}${feed()}</div>`;
 if(page==='rules')return ruleCards()+safetySettings();if(page==='trades')return tradesView();if(page==='analytics')return analytics();if(page==='activity')return feed(true);return settingsView();
}
function safetySettings(){const p=state.safety.policy;const labels={max_entries:'Max entries per window / slave',entry_window:'Window (seconds)',max_positions:'Max simultaneous copies / slave',max_signal_age:'Max signal age (seconds)',protection_timeout:'SL/TP confirmation deadline (seconds)',unprotected_timeout:'Max time without SL (seconds)',disconnect_timeout:'Connection loss deadline (seconds)'};return `<section class="card settings-block"><h2>Slave protection</h2><p class="muted">Failures block new copies and close all positions and pending orders on the affected slave. If the broker is disconnected, the request remains queued. SL/TP follow the master unless manually overridden; a take profit is optional. With immediate copies enabled, a confirmed entry is copied even before its stop loss arrives; if the slave position still has no stop loss when the deadline expires, the safety stop closes the affected slave.</p><form id="safety-policy" class="rule-grid"><label class="switch-label" style="grid-column:1/-1"><input name="copy_without_stop_loss" type="checkbox" ${p.copy_without_stop_loss?'checked':''}> Copy entries without stop loss (SL deadline applies)</label>${Object.entries(labels).map(([k,label])=>`<label>${label}<input name="${k}" type="number" min="1" value="${p[k]}" required></label>`).join('')}<button class="primary">Save protection rules</button></form></section>`}
function bindResync(){ document.querySelectorAll('[data-resync]').forEach(b=>b.onclick=()=>modal('Restore master protection?','Replace individual slave SL/TP with current master prices. Closes always follow the master.','',async()=>{await api('mapping/resync',{id:b.dataset.resync});toast('Master SL/TP will be restored on the next reconciliation.')}));}
function bindSafetyReset(){const b=document.querySelector('#reset-safety');if(b)b.onclick=async()=>{try{await api('safety/reset',{});await refresh();toast('Safety stop reset. New copies remain paused.')}catch(error){toast(error.message)}}}
function bind(){
 document.querySelectorAll('[data-remove-account]').forEach(b=>b.onclick=()=>removeAccount(b.dataset.removeAccount));
 document.querySelectorAll('[data-risk]').forEach(b=>b.onclick=()=>editRisk(b.dataset.risk));
 document.querySelectorAll('[data-goals]').forEach(b=>b.onclick=()=>editGoals(b.dataset.goals));
 bindResync();
 document.querySelector('#connection-status')?.addEventListener('click',()=>modal('Connection status','Green means the website is reachable, engine and protection monitor are current, all relevant accounts are synchronized and no errors are outstanding.',`<div>${[{label:'Website / API',ok:Date.now()-lastFetched<12000&&navigator.onLine!==false},...state.health].map(x=>`<div class="health-row"><span>${esc(x.label)}</span><span class="${x.ok?'positive':'negative'}">${x.ok?'OK':'Not ready'}</span></div>`).join('')}</div>`,async()=>{},'Close'));
 document.querySelector('#emergency')?.addEventListener('click',()=>{const relayed=state.accounts.some(a=>a.role==='overlord');const description=relayed?'Close ALL positions and cancel pending orders on the relay master and every assigned slave, including manual trades and other instruments. The Overlord source remains unchanged. New copies stay blocked until manually reset. Closing waits if a broker is disconnected.':'Close ALL positions and cancel pending orders on every assigned slave, including manual trades and other instruments. The master remains unchanged. New copies stay blocked until manually reset. Closing waits if a broker is disconnected.';const box=modal(relayed?'Close the copy chain?':'Close all slaves?',description,'',async()=>{await api('emergency',{});toast('Emergency stop saved. Check broker confirmation in the dashboard.')},relayed?'Close relay and slaves':'Close all slaves now');box.querySelector('[type=submit]').className='panic'});
 bindSafetyReset();
 document.querySelector('#safety-policy')?.addEventListener('submit',async event=>{event.preventDefault();try{const payload={};for(const el of event.target.elements){if(!el.name)continue;payload[el.name]=el.type==='checkbox'?el.checked:Number(el.value)}await api('safety/policy',payload);await refresh();toast('Protection rules saved.')}catch(error){toast(error.message)}});

 document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>navigate(b.dataset.page));
 document.querySelectorAll('[data-period]').forEach(b=>b.onclick=()=>{period=b.dataset.period;render()});
 document.querySelector('#account-filter')?.addEventListener('change',e=>{accountFilter=e.target.value;const a=state.accounts.find(a=>a.id===accountFilter);if(a?.currency)currency=a.currency;render()});
 document.querySelector('#currency-filter')?.addEventListener('change',e=>{currency=e.target.value;render()});
 document.querySelector('#more-button')?.addEventListener('click',()=>{const sheet=document.querySelector('.more-sheet'),backdrop=document.querySelector('.more-backdrop'),open=sheet.hidden;sheet.hidden=!open;backdrop.hidden=!open;document.querySelector('#more-button').setAttribute('aria-expanded',String(open))});
 document.querySelector('.more-backdrop')?.addEventListener('click',closeMore);
 document.querySelector('#refresh')?.addEventListener('click',async()=>{try{await refresh();toast('Workspace refreshed.')}catch(error){toast(error.message)}});
 document.querySelectorAll('[data-logout]').forEach(b=>b.onclick=async()=>{try{await api('logout',{});session={};await start()}catch(error){toast(error.message)}});
 document.querySelectorAll('#connect,[data-connect]').forEach(b=>b.onclick=connectCTrader);
 document.querySelector('#add')?.addEventListener('click',addAccount);
 document.querySelectorAll('[data-edit-account]').forEach(b=>b.onclick=()=>editAccount(b.dataset.editAccount));
 document.querySelector('#change-password')?.addEventListener('click',changePassword);
 document.querySelector('#pause')?.addEventListener('click',async()=>{try{await api('pause',{paused:!state.paused});await refresh();toast(state.paused?'New copies paused. Open positions remain synchronized.':'New confirmed master entries will now be copied.')}catch(error){toast(error.message)}});
 document.querySelectorAll('[data-rule]').forEach(form=>form.onsubmit=async event=>{event.preventDefault();const button=form.querySelector('button[type=submit]');button.disabled=true;try{const instruments=[...form.querySelectorAll('[data-instrument][data-field="lots"]')].map(input=>{const key=input.dataset.instrument;const flag=form.querySelector('[data-instrument="'+key+'"][data-field="enabled"]');return {instrument:key,lots:Number(input.value),enabled:!!flag?.checked}});await api('rules',{id:form.dataset.rule,enabled:form.elements.enabled.checked,instruments});await refresh();toast('Copy rule saved.')}catch(error){toast(error.message)}finally{button.disabled=false}});
 document.querySelector('#export')?.addEventListener('click',exportTrades);
}
function modal(title,description,fields,onSubmit,submitLabel='Save'){
 const previous=document.activeElement;const overlay=document.createElement('div');overlay.className='modal-bg';
 overlay.innerHTML=`<form class="card modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button type="button" class="modal-close" aria-label="Close">${icon('close')}</button><h2 id="modal-title">${title}</h2><p>${description}</p>${fields}<div class="error" role="alert"></div><div class="actions"><button type="button" data-cancel>Cancel</button><button class="primary" type="submit">${submitLabel}</button></div></form>`;
 app.append(overlay);
 const close=()=>{overlay.remove();document.removeEventListener('keydown',keydown);previous?.focus()};
 const keydown=event=>{if(event.key==='Escape')close();if(event.key==='Tab'){const nodes=[...overlay.querySelectorAll('input,select,button,a')].filter(n=>!n.disabled);if(event.shiftKey&&document.activeElement===nodes[0]){event.preventDefault();nodes.at(-1).focus()}else if(!event.shiftKey&&document.activeElement===nodes.at(-1)){event.preventDefault();nodes[0].focus()}}};
 document.addEventListener('keydown',keydown);overlay.querySelector('.modal-close').onclick=close;overlay.querySelector('[data-cancel]').onclick=close;overlay.querySelector('input,select,button').focus();
 overlay.querySelector('form').onsubmit=async event=>{event.preventDefault();const button=event.target.querySelector('[type=submit]');button.disabled=true;try{await onSubmit(Object.fromEntries(new FormData(event.target)));close();await refresh()}catch(error){overlay.querySelector('.error').textContent=error.message}finally{button.disabled=false}};
 return overlay;
}
function addAccount(){const available=state.discovered.filter(a=>!state.accounts.some(x=>x.id===a.id));if(!available.length){toast('All authorized accounts are already assigned. Connect another cTrader ID.');return}
 const roleOptions=`${!state.accounts.some(a=>a.role==='overlord')?'<option value="overlord">Overlord · upstream source</option>':''}${!state.accounts.some(a=>a.role==='master')?'<option value="master">Master · relay account</option>':''}<option value="slave">Slave · destination</option>`;
 modal('Add trading account','Choose an authorized cTrader account. The account starts with copying disabled; configure and enable its copy rule after synchronization.',`<label for="broker-account">Authorized cTrader account</label><select id="broker-account" name="id">${available.map(a=>`<option value="${esc(a.id)}">${esc(a.broker||'cTrader')} · #${esc(a.login||a.broker_id)} · ${a.environment}</option>`).join('')}</select><label for="account-name">Account name</label><input id="account-name" name="name" maxlength="60" required placeholder="e.g. Relay Master"><div class="detail-grid"><div><label for="provider">Provider</label><select id="provider" name="provider"><option>Pepperstone</option><option>FTMO</option></select></div><div><label for="role">Role</label><select id="role" name="role">${roleOptions}</select></div></div><label for="kind">Capital type</label><select id="kind" name="kind"><option value="real">Real own capital</option><option value="simulated">Simulated prop capital</option></select><div class="detail-grid"><div><label for="symbol">Broker XAU/USD symbol</label><input id="symbol" name="symbol" value="XAUUSD" maxlength="40" required></div><div><label for="lots">Gold lots per copied entry</label><input id="lots" name="lots" type="number" value="0.10" min="0.01" max="100" step="0.01" required></div></div><div class="detail-grid"><div><label for="symbol-nas100">Broker NAS100 symbol (optional)</label><input id="symbol-nas100" name="symbol_nas100" maxlength="40" placeholder="e.g. NAS100 or US100.cash"></div><div><label for="lots-nas100">NAS100 lots per copied entry</label><input id="lots-nas100" name="lots_nas100" type="number" value="0.10" min="0.01" max="100" step="0.01"></div></div>`,async body=>{const instruments=[{instrument:'XAUUSD',symbol:body.symbol,lots:Number(body.lots)}];if((body.symbol_nas100||'').trim())instruments.push({instrument:'NAS100',symbol:body.symbol_nas100.trim(),lots:Number(body.lots_nas100||0.10)});await api('accounts',{id:body.id,name:body.name,provider:body.provider,kind:body.kind,role:body.role,instruments});toast('Account added. The engine is loading broker data.')},'Connect account');
 const provider=document.querySelector('#provider');provider.onchange=()=>{document.querySelector('#kind').value=provider.value==='FTMO'?'simulated':'real'};
}
function removeAccount(id){const a=state.accounts.find(a=>a.id===id);modal('Remove '+esc(a.name)+'?','Remove this '+(a.role==='overlord'?'Overlord source':a.role==='master'?'master relay':'slave')+' from the copier. New copies will be paused. The engine must confirm there are no open positions, pending orders or unresolved copy commands. Your broker account, authorization and recorded trading history are retained, so you can add the account again.','',async()=>{await api('account/remove',{id});if(accountFilter===id)accountFilter='all';toast('Removal requested. The engine is checking the broker account.')} ,'Remove account')}
function editAccount(id){
 const account=state.accounts.find(a=>a.id===id);
 const fields=catalog().map(c=>{const row=accountInstrument(account,c.key);return `<label for="edit-symbol-${esc(c.key)}">${esc(c.label)} broker symbol</label><input id="edit-symbol-${esc(c.key)}" name="symbol_${esc(c.key)}" value="${esc(row?.symbol_name||'')}" maxlength="40" placeholder="${esc(c.key==='NAS100'?'e.g. NAS100 or US100.cash':c.key)}">`}).join('');
 modal('Account settings','Enter the exact broker symbol for each instrument. Leave an instrument blank to remove it; changing a symbol triggers a short account synchronization.',`<label for="edit-name">Account name</label><input id="edit-name" name="name" value="${esc(account.name)}" maxlength="60" required>${fields}${account.error?'<p class="error">'+esc(account.error)+'</p>':''}`,async body=>{const instruments=catalog().map(c=>({instrument:c.key,symbol:String(body['symbol_'+c.key]||'').trim()})).filter(x=>x.symbol||accountInstrument(account,x.instrument));await api('account/update',{id,name:body.name,instruments});toast('Account settings saved. Broker symbols will synchronize.')});
}
function changePassword(){modal('Change password','Other signed-in sessions will end after this change.',`<label for="current">Current password</label><input id="current" name="current" type="password" autocomplete="current-password" required><label for="new-password">New password</label><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="12" maxlength="512" required>`,async body=>{await api('password',body);toast('Password changed.')})}
async function connectCTrader(){try{const grant=await api('ctrader/connect',{});sessionStorage.setItem('gimm-oauth-state',grant.state);location.assign(grant.url)}catch(error){toast(error.message)}}
async function handleCallback(){
 const url=new URL(location.href);if(url.pathname!=='/ctrader/callback')return;
 const code=url.searchParams.get('code'),returned=url.searchParams.get('state'),expected=sessionStorage.getItem('gimm-oauth-state');
 history.replaceState({},'','/?view=settings');page='settings';render();
 if(!code||!expected||(returned&&returned!==expected)){toast('The cTrader authorization could not be matched to your session. Please reconnect.');return}
 if(returned===expected){try{await api('ctrader/exchange',{code,state:expected});sessionStorage.removeItem('gimm-oauth-state');await refresh();toast('cTrader authorized. The engine is loading available accounts.')}catch(error){toast(error.message)}}
 else{
  // Spotware's documented flow does not guarantee state echo. Do not silently accept an unsolicited code.
  modal('Complete cTrader authorization','cTrader redirected you here. If you just started this authorization, complete it below. The authorization will be linked to your signed-in session.','',async()=>{await api('ctrader/exchange',{code,state:expected});sessionStorage.removeItem('gimm-oauth-state');toast('Authorization saved. Loading accounts.')},'Complete my authorization');
 }
}
function exportTrades(){const trades=filteredTrades();const rows=[['Account','Position','Closed at','Net PnL','Currency'],...trades.map(t=>[state.accounts.find(a=>a.id===t.account_id)?.name,t.position_id,new Date(t.timestamp).toISOString(),t.net,currency])];const csv=rows.map(row=>row.map(v=>'"'+String(v??'').replace(/^[=+@-]/,"'").replaceAll('"','""')+'"').join(';')).join('\r\n');const url=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='gimm-trades.csv';a.click();URL.revokeObjectURL(url);toast(trades.length+' trades exported.')}
backdrop();
start();
