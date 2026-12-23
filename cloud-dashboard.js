// Independent, read-only cloud view. Credentials live only in this page's memory.
(() => {
  'use strict';
  const form=document.getElementById('cloudConnectForm');
  if(!form) return;
  const urlInput=document.getElementById('cloudWorkerUrl'), tokenInput=document.getElementById('cloudAccessToken');
  const status=document.getElementById('cloudStatus'), records=document.getElementById('cloudRecords');
  const disconnect=document.getElementById('cloudDisconnect');
  let connection=null, timer=null, generation=0, busy=false;
  const time=ms=>Number.isFinite(ms)?new Date(ms).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST':'Unknown';
  const price=n=>Number.isFinite(n)?'₹'+n.toFixed(2):'—';
  function render(signals) {
    records.replaceChildren();
    for(const s of signals.slice(0,20)) {
      const card=document.createElement('article');
      const title=document.createElement('strong');
      title.textContent=`${s.dir} ${s.strike} · ${s.letter} · ${s.lifecycle}`;
      const detail=document.createElement('p');
      detail.textContent=`${time(s.createdMs)} · Expiry ${s.expiry} · Entry snapshot ${price(s.entry)} · SL ${price(s.sl)} · Targets ${(s.t||[]).map(price).join(' / ')}`;
      const reason=document.createElement('p');
      reason.textContent=s.invalidReason||s.reason||'';
      card.append(title,detail,reason); records.append(card);
    }
    if(!signals.length) records.textContent='No cloud signals recorded yet.';
  }
  async function refresh() {
    if(!connection || busy) return;
    const c=connection, version=generation; busy=true;
    try {
      const options={headers:{Authorization:'Bearer '+c.token},cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(15000)};
      const [a,b]=await Promise.all([fetch(c.origin+'/api/status',options),fetch(c.origin+'/api/signals',options)]);
      if(!a.ok || !b.ok) throw Error(a.status===401||b.status===401?'Access token rejected':'Connection or origin rejected');
      const [scan,data]=await Promise.all([a.json(),b.json()]);
      if(version!==generation) return;
      const last=scan.lastScan;
      status.textContent=last?`Last scan ${time(last.started_ms)} · ${last.status} · ${last.reason||''}. Records are snapshots; verify current data before any entry.`:'Connected · No scanner runs recorded yet.';
      render(Array.isArray(data.signals)?data.signals:[]);
    } catch(e) {
      if(version===generation) {
        status.textContent='Cloud data unavailable · '+String(e.message||e)+'. Previous records cleared.';
        records.replaceChildren();
      }
    } finally { busy=false; }
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    let url;
    try { url=new URL(urlInput.value.trim()); } catch { status.textContent='Enter a valid Worker URL.'; return; }
    if(url.protocol!=='https:' || url.username || url.password || url.pathname!=='/' || url.search || url.hash) {
      status.textContent='Use the HTTPS Worker base URL without a path.'; return;
    }
    if(timer) clearInterval(timer);
    generation++; connection={origin:url.origin,token:tokenInput.value};
    tokenInput.value=''; disconnect.hidden=false;
    status.textContent='Connecting…'; records.replaceChildren();
    refresh(); timer=setInterval(refresh,60000);
  });
  disconnect.addEventListener('click',()=>{
    generation++; connection=null; if(timer) clearInterval(timer); timer=null;
    tokenInput.value=''; disconnect.hidden=true; status.textContent='Disconnected.'; records.replaceChildren();
  });
})();
