import { useState, useEffect, useRef } from 'react';
import { html } from '../lib/html.js';
import { Hd, Emp } from '../components/Common.js';
import { getGmailStatus, connectGmail, disconnectGmail, startGmailSync, getInboxSummary, getInboxEmails, setEmailHandled, deleteEmail, cleanupJobAlerts, getTask, isAllowedGoogleAuthorizeUrl, flashText, gmailWebUrl, formatInboxDate, createTaskPollScheduler, taskText, getEnabledProviderNames } from '../api/inbox.js';

const CATS=['All','INTERVIEW','ASSESSMENT','OFFER','APPLICATION_UPDATE','REJECTION','OTHER_CAREER'];
const LABEL={All:'All',INTERVIEW:'Interviews',ASSESSMENT:'Assessments',OFFER:'Offers',APPLICATION_UPDATE:'Updates',REJECTION:'Rejections',OTHER_CAREER:'Other'};
const CAT_COLOR={INTERVIEW:'#0a66c2',ASSESSMENT:'#7c5cdb',OFFER:'#1f8f5f',APPLICATION_UPDATE:'#6b7c93',REJECTION:'#d46060',OTHER_CAREER:'#6b7c93'};

function fmtDate(v){ return formatInboxDate(v); }
function Inbox({setConn}){
  const [status,setStatus]=useState({loading:true,configured:false,connected:false,status:null,account:null,flash:null,lastSyncedAt:null});
  const [summary,setSummary]=useState({total:0,unhandledActions:0,jobAlertCount:0,byCategory:{},upcoming:[]});
  const [items,setItems]=useState([]); const [nextCursor,setNextCursor]=useState(null);
  const [cat,setCat]=useState('All'); const [needsActionOnly,setNeedsActionOnly]=useState(false); const [q,setQ]=useState(''); const [qDebounced,setQDebounced]=useState(''); const [showHandled,setShowHandled]=useState(false);
  const [busy,setBusy]=useState(''); const [notice,setNotice]=useState(''); const [err,setErr]=useState(''); const [task,setTask]=useState(null);
  const [ack,setAck]=useState(false); const [deleteImported,setDeleteImported]=useState(true); const [confirmDisconnect,setConfirmDisconnect]=useState(false);
  const [providers,setProviders]=useState([]); const [confirmDeleteId,setConfirmDeleteId]=useState(null); const [confirmCleanupAlerts,setConfirmCleanupAlerts]=useState(false);
  const pollRef=useRef(null);

  useEffect(()=>{ const t=setTimeout(()=>setQDebounced(q),300); return ()=>clearTimeout(t); },[q]);
  const loadStatus=async()=>{ try{ const s=await getGmailStatus(); setStatus({loading:false,...s}); setConn&&setConn(v=>({...v,gmail:s.connected?1:0})); if(s.flash) setNotice(flashText(s.flash)); }catch(e){ setStatus(s=>({...s,loading:false})); setErr(e.message||'Could not load Gmail status.'); } };
  const loadSummary=async()=>{ try{ setSummary(await getInboxSummary()); }catch{} };
  const loadList=async(reset=true,cursor=null)=>{ try{ const r=await getInboxEmails({category:cat!=='All'?cat:undefined,needsAction:needsActionOnly?true:undefined,handled:showHandled?undefined:false,q:qDebounced,cursor,limit:25}); setItems(prev=>reset?r.items:[...prev,...r.items]); setNextCursor(r.nextCursor); }catch(e){ setErr(e.message||'Could not load inbox.'); } };

  useEffect(()=>{ loadStatus(); getEnabledProviderNames().then(setProviders).catch(()=>{}); },[]);
  useEffect(()=>{ if(status.connected) { loadSummary(); loadList(true,null); } },[status.connected,cat,needsActionOnly,qDebounced,showHandled]);
  useEffect(()=>()=>{ pollRef.current?.stop(); },[]);

  const onConnect=async()=>{ setErr(''); setNotice(''); if(!ack) return; setBusy('connect'); try{ const r=await connectGmail(); if(!isAllowedGoogleAuthorizeUrl(r.authorizeUrl)) throw new Error('Unexpected authorization URL.'); window.location.assign(r.authorizeUrl); }catch(e){ setErr(e.message||'Could not start Gmail connection.'); setBusy(''); } };
  const onDisconnect=async()=>{ if(!confirmDisconnect){ setConfirmDisconnect(true); return; } setBusy('disconnect'); setErr(''); try{ await disconnectGmail(deleteImported); setConfirmDisconnect(false); setStatus(s=>({...s,connected:false,account:null,status:null})); setItems([]); setSummary({total:0,unhandledActions:0,byCategory:{},upcoming:[]}); setConn&&setConn(v=>({...v,gmail:0})); setNotice(deleteImported?'Gmail disconnected and imported emails removed.':'Gmail disconnected. Imported emails kept.'); }catch(e){ setErr(e.message||'Could not disconnect Gmail.'); } finally{ setBusy(''); } };
  const onSync=async()=>{ setBusy('sync'); setErr(''); setNotice(''); try{ const r=await startGmailSync(); const id=r?.task?.id; if(!id){ setBusy(''); return; } const poll=createTaskPollScheduler(async()=>{ const t=await getTask(id); setTask(t); if(t.status==='SUCCEEDED'||t.status==='FAILED'){ pollRef.current?.stop(); setBusy(''); const currentStatus=await getGmailStatus(); setStatus(s=>({...s,...currentStatus,loading:false})); const completed={...t,result:currentStatus.lastSync||{added:0,failed:0,skipped:0}}; setTask(completed); setNotice(taskText(completed)); await loadSummary(); await loadList(true,null); } }); pollRef.current=poll; poll.start(); }catch(e){ setErr(e.message||'Could not start sync.'); setBusy(''); } };
  const onToggleHandled=async(item)=>{ try{ const updated=await setEmailHandled(item.id,!item.handled); setItems(arr=>arr.map(x=>x.id===item.id?updated:x)); loadSummary(); }catch(e){ setErr(e.message||'Could not update email.'); } };
  const onDelete=async(id)=>{ if(confirmDeleteId!==id){ setConfirmDeleteId(id); return; } try{ await deleteEmail(id); setItems(arr=>arr.filter(x=>x.id!==id)); setConfirmDeleteId(null); loadSummary(); }catch(e){ setErr(e.message||'Could not remove email.'); } };
  const onCleanupAlerts=async()=>{ if(!confirmCleanupAlerts){ setConfirmCleanupAlerts(true); return; } try{ const result=await cleanupJobAlerts(); setConfirmCleanupAlerts(false); setNotice(`Removed ${result.removed} job alerts.`); await loadSummary(); await loadList(true,null); }catch(e){ setErr(e.message||'Could not remove job alerts.'); } };

  const names=providers;
  return html`<section>
    <${Hd} t="Career Inbox" p="Interview invites, assessments, offers and updates, sorted for you.">
      ${status.connected && html`<div class="row" style=${{gap:8}}>
        <button class="btn s" disabled=${busy==='sync'} onClick=${onSync}>${busy==='sync'?'Syncing...':'Sync now'}</button>
        ${summary.jobAlertCount>0?html`<button class="btn s" onClick=${onCleanupAlerts}>${confirmCleanupAlerts?'Click again to remove':'Remove job alerts'} (${summary.jobAlertCount})</button>`:''}
        <button class="btn g" disabled=${busy==='disconnect'} onClick=${onDisconnect}>${confirmDisconnect?'Confirm disconnect':'Disconnect'}</button>
      </div>`}
    <//>

    ${notice && html`<div class="card" style=${{padding:'10px 14px',marginBottom:12}}>${notice}</div>`}
    ${err && html`<div class="card" style=${{padding:'10px 14px',marginBottom:12,borderColor:'var(--warn,#d46060)'}}>${err}</div>`}

    ${status.loading && html`<${Emp} t="Loading inbox" p="Checking Gmail connection."/>`}

    ${!status.loading && !status.configured && html`<${Emp} t="Gmail integration is not configured on this server" p="Ask the server owner to set Gmail OAuth credentials."/>`}

    ${!status.loading && status.configured && !status.connected && html`<div class="card" style=${{maxWidth:760}}>
      <div class="hd"><h3>Connect Gmail (read-only)</h3></div>
      <p style=${{margin:'0 0 10px 0',color:'var(--mu)'}}>Career Agent reads career-related emails only. It cannot send, delete, archive, label, or change any email in Gmail. Only job-related emails are kept. Email text is processed by the AI providers you enabled${names.length?`: ${names.join(', ')}`:''}. Email bodies are never stored.</p>
      ${status.status==='NEEDS_REAUTH' && html`<p style=${{margin:'0 0 10px 0',color:'var(--mu)'}}><b>Gmail access expired. Reconnect.</b> Google test-mode apps can expire weekly.</p>`}
      <label style=${{display:'flex',gap:8,alignItems:'flex-start',margin:'10px 0'}}>
        <input type="checkbox" checked=${ack} onChange=${e=>setAck(e.target.checked)} />
        <span>I understand that email text will be sent to my enabled AI providers for classification.</span>
      </label>
      <div class="row" style=${{gap:8}}><button class="btn p" disabled=${!ack||busy==='connect'} onClick=${onConnect}>Connect Gmail</button></div>
    </div>`}

    ${!status.loading && status.connected && html`<div>
      <div class="card" style=${{padding:'12px 14px',marginBottom:12}}>
        <div class="row" style=${{justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
          <div style=${{minWidth:0}}>
            <div style=${{fontWeight:600}}>${status.account?.email||'Connected Gmail account'}</div>
            <div style=${{fontSize:12,color:'var(--mu)'}}>Last synced: ${status.lastSyncedAt?`${fmtDate(status.lastSyncedAt)}${status.lastSync?` (${status.lastSync.added} added, ${status.lastSync.failed} failed)`:''}`:'Never'}${task?` • ${taskText(task)}`:''}</div>
          </div>
          <label style=${{display:'flex',gap:8,alignItems:'center',fontSize:12,color:'var(--mu)'}}>
            <input type="checkbox" checked=${deleteImported} onChange=${e=>setDeleteImported(e.target.checked)} /> Also delete imported emails on disconnect
          </label>
        </div>
      </div>

      <div class="row" style=${{marginBottom:10,flexWrap:'wrap',gap:8}}>
        ${CATS.map(x=>html`<button key=${x} class=${'chip fl '+(cat===x && !needsActionOnly?'on':'')} onClick=${()=>{setCat(x); setNeedsActionOnly(false);}}>${LABEL[x]}${x!=='All'?` (${summary.byCategory?.[x]||0})`:''}</button>`)}
        <button class=${'chip fl '+(needsActionOnly?'on':'')} onClick=${()=>setNeedsActionOnly(v=>!v)}>Needs action (${summary.unhandledActions||0})</button>
      </div>
      <div class="row" style=${{marginBottom:12,gap:10,flexWrap:'wrap',alignItems:'center'}}>
        <input class="inp" style=${{maxWidth:320}} placeholder="Search sender, subject, company, summary" value=${q} onInput=${e=>setQ(e.target.value)} />
        <label style=${{display:'flex',gap:6,alignItems:'center',fontSize:13,color:'var(--mu)'}}><input type="checkbox" checked=${showHandled} onChange=${e=>setShowHandled(e.target.checked)} /> Show handled</label>
      </div>

      ${summary.upcoming?.length>0 && html`<div class="card" style=${{padding:'12px 14px',marginBottom:12}}>
        <div style=${{fontWeight:600,marginBottom:6}}>Upcoming</div>
        ${summary.upcoming.map(u=>html`<div key=${u.emailId+u.label+u.dateText} style=${{fontSize:13,color:'var(--mu)',marginBottom:4,minWidth:0}}><b>${u.label}:</b> ${u.dateText}${u.iso?` (${fmtDate(u.iso)})`:''} — ${u.subject}</div>`)}
      </div>`}

      ${items.length===0 ? html`<${Emp} t="No career emails yet" p="Run Sync now after connecting Gmail. Only job-related emails are imported."/>` : html`<div class="grid" style=${{gap:10}}>
        ${items.map(item=>html`<article key=${item.id} class="card" style=${{padding:'14px 16px',minWidth:0}}>
          <div class="row" style=${{justifyContent:'space-between',gap:8,alignItems:'flex-start',flexWrap:'wrap'}}>
            <div style=${{minWidth:0,flex:'1 1 260px'}}>
              <div class="row" style=${{gap:8,alignItems:'center',flexWrap:'wrap',marginBottom:6}}>
                <span class="chip on" style=${{borderColor:CAT_COLOR[item.category]||'var(--ln)',color:CAT_COLOR[item.category]||'var(--ink)'}}>${LABEL[item.category]||item.category}</span>
                ${item.actionRequired && !item.handled && html`<span class="chip" style=${{borderColor:'var(--ac)',color:'var(--ac)'}}>Action needed</span>`}
                ${item.handled && html`<span class="chip">Handled</span>`}
              </div>
              <div style=${{fontWeight:700,marginBottom:4,overflowWrap:'anywhere'}}>${item.subject}</div>
              <div style=${{fontSize:13,color:'var(--mu)',marginBottom:4,overflowWrap:'anywhere'}}>${item.fromName?`${item.fromName} <${item.fromAddress}>`:item.fromAddress}${item.company?` • ${item.company}`:''}</div>
              <div style=${{fontSize:12,color:'var(--mu)',marginBottom:8}}>${fmtDate(item.receivedAt)}</div>
              <div style=${{fontSize:14,lineHeight:1.5,overflowWrap:'anywhere',whiteSpace:'pre-wrap'}}>${item.summary}</div>
              ${item.actionText && html`<div style=${{marginTop:8,fontSize:13,overflowWrap:'anywhere'}}><b>Action:</b> ${item.actionText}</div>`}
              ${item.importantDates?.length>0 && html`<div style=${{marginTop:8,fontSize:13,color:'var(--mu)'}}>${item.importantDates.map((d,i)=>html`<div key=${i} style=${{overflowWrap:'anywhere'}}><b>${d.label}:</b> ${d.dateText}${d.iso?` (${fmtDate(d.iso)})`:''}</div>`)}</div>`}
            </div>
            <div class="row" style=${{gap:8,flexWrap:'wrap'}}>
              <a class="btn s" href=${gmailWebUrl(item.gmailMessageId)} target="_blank" rel="noopener noreferrer">Open in Gmail</a>
              <button class="btn g" onClick=${()=>onToggleHandled(item)}>${item.handled?'Undo':'Mark handled'}</button>
              <button class="btn g" onClick=${()=>onDelete(item.id)}>${confirmDeleteId===item.id?'Confirm remove':'Remove'}</button>
            </div>
          </div>
        </article>`)}
      </div>`}
      ${nextCursor && html`<div class="row" style=${{marginTop:12}}><button class="btn s" onClick=${()=>loadList(false,nextCursor)}>Load more</button></div>`}
      <p style=${{marginTop:12,fontSize:12,color:'var(--mu)'}}>Summaries are written by AI and may be wrong. Check the original email before acting.</p>
    </div>`}
  </section>`;
}

export { Inbox };
