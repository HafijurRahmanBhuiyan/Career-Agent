import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { html } from '../lib/html.js';
import { Hd } from '../components/Common.js';
import { ASSISTANT_PROMPTS, TOOL_LABELS, assistantErrorText, confirmAssistantAction, executeAssistantAction } from '../api/assistant.js';
import * as store from '../api/assistantStore.js';

const friendlyTools=(names=[])=>[...new Set(names)].map(name=>TOOL_LABELS[name]||name).join(', ');
const streamStatus=(item)=>{if(item.status==='reconnecting')return'Connection lost. Checking whether the answer was saved…';if(item.status==='tools')return'Looking at: '+friendlyTools(item.tools);if(item.status==='writing')return'Writing…';return'Thinking…'};

function Assist({ go=()=>{}, T=()=>{} }) {
  const s = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [confirmAction, setConfirmAction] = useState('');
  const transcript = useRef(null);
  const nearBottom = useRef(true);
  const messages = store.getCurrentMessages();
  const pendingAny = Boolean(s.pending);
  const currentId = s.currentId;

  useEffect(() => { store.init().catch(() => {}); }, []);
  useEffect(() => { nearBottom.current = true; }, [currentId]);
  useEffect(() => { const el=transcript.current; if(el&&nearBottom.current)el.scrollTop=el.scrollHeight; }, [messages.length, messages[messages.length-1]?.content, messages[messages.length-1]?.status, s.notice, currentId]);

  const onScroll=()=>{const el=transcript.current;if(el)nearBottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<80};
  const send = async (text) => {
    nearBottom.current = true;
    try { await store.send(text); }
    catch (error) { T(assistantErrorText(error)); }
  };
  const saveGoal = async () => {
    try { await store.saveGoal(s.goal); T('Career goal saved.'); }
    catch { T('Could not save your career goal.'); }
  };
  const runAction = async (action, key) => {
    if (!confirmAssistantAction(confirmAction, key)) { setConfirmAction(key); return; }
    setConfirmAction('');
    try {
      await executeAssistantAction(action, { go });
      if (action.type === 'ANALYZE_REPO') T('Repository analysis started.');
      else if (action.type === 'DRAFT_LINKEDIN_FROM_REPO') T('LinkedIn draft created.');
      else if (action.type === 'SAVE_JOB') T('Job saved.');
    } catch (error) {
      T(assistantErrorText(error));
    }
  };
  const removeConversation = async (id) => {
    try {
      const result = await store.remove(id);
      if (result.confirmed && s.confirmDelete === id) setConfirmAction('');
    } catch { T('Could not delete this chat.'); }
  };
  const onKeyDown = (event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(s.draft); } };

  return html`<section><${Hd} t="AI Assistant" p="Ask about jobs, your CV, skill gaps or your next career move."/><div class="g2" style=${{gridTemplateColumns:'minmax(0,1.55fr) minmax(260px,0.75fr)',alignItems:'start'}}>
    <div class="card chat" style=${{minWidth:0}}><div class="row" style=${{justifyContent:'space-between',marginBottom:12}}><h3 style=${{margin:0}}>Conversation</h3><button class="btn s" onClick=${() => { setConfirmAction(''); store.newChat(); }}>New chat</button></div>
      <div class="msgs" ref=${transcript} onScroll=${onScroll} style=${{minHeight:260,maxHeight:'58vh',overflowY:'auto'}}>${messages.length?messages.map((item,index)=>html`<div key=${index} class=${'m '+(item.role==='USER'?'u':'')} style=${{whiteSpace:'pre-wrap',overflowWrap:'anywhere',minWidth:0}}><div>${item.content}${item.streaming?'▍':''}</div>${item.streaming?html`<div class="mu sm" style=${{marginTop:6}} aria-live="polite">${streamStatus(item)}</div>`:null}${item.role==='ASSISTANT'&&item.toolsUsed?.length?html`<div class="mu sm" style=${{marginTop:8}}>Looked at: ${friendlyTools(item.toolsUsed)}</div>`:null}${item.role==='ASSISTANT'&&item.actions?.length?html`<div class="row" style=${{marginTop:10,flexWrap:'wrap'}}>${item.actions.map((action,actionIndex)=>{const key=`${currentId}:${index}:${actionIndex}:${action.type}`;const confirmed=confirmAction===key;return html`<button key=${key} class="btn s" onClick=${()=>runAction(action,key)}>${confirmed?'Confirm: ':''}${action.label}</button>`})}</div>`:null}</div>`):html`<div class="mu" style=${{padding:'26px 8px'}}>Ask about your career, or choose a prompt below.</div>`}</div>
      ${s.notice?html`<div role="status" aria-live="polite" style=${{marginTop:10,color:'#9a3b1a',fontSize:13,overflowWrap:'anywhere'}}>${s.notice}</div>`:null}
      ${!messages.length?html`<div class="row" style=${{margin:'12px 0',flexWrap:'wrap'}}>${ASSISTANT_PROMPTS.map(prompt=>html`<button key=${prompt} class="chip fl" disabled=${pendingAny} onClick=${()=>send(prompt)}>${prompt}</button>`)}</div>`:null}
      <div class="row" style=${{alignItems:'end',flexWrap:'nowrap',marginTop:10}}><textarea aria-label="Message" value=${s.draft} maxLength="2000" disabled=${pendingAny} placeholder="Ask anything about your career" onInput=${event=>store.setDraft(event.target.value)} onKeyDown=${onKeyDown} style=${{flex:1,minWidth:0,minHeight:70,resize:'vertical'}}/><button class="btn p" disabled=${pendingAny||!s.draft.trim()} onClick=${()=>send(s.draft)}>Send</button></div><div class="mu sm" style=${{textAlign:'right',marginTop:4}}>${s.draft.length}/2000</div>
    </div>
    <div style=${{minWidth:0,display:'grid',gap:14}}><div class="card" style=${{minWidth:0}}><h3>Chats</h3><div style=${{display:'grid',gap:7}}>${s.conversations.map(item=>html`<div key=${item.id} class="row" style=${{alignItems:'center',flexWrap:'nowrap',minWidth:0}}><button class="chip fl" style=${{flex:1,minWidth:0,textAlign:'left',overflowWrap:'anywhere'}} onClick=${()=>{ setConfirmAction(''); store.select(item.id); }}>${item.title}</button><button class="btn s" onClick=${()=>removeConversation(item.id)}>${s.confirmDelete===item.id?'Confirm delete':'Delete'}</button></div>`)}</div><p class="mu sm">Your chats are saved to your account.</p></div>
      <div class="card" style=${{minWidth:0}}><h3>Career goal</h3><p class="mu sm">The assistant can use this goal to tailor career advice.</p><textarea aria-label="Career goal" value=${s.goal} maxLength="1000" onInput=${event=>store.setGoalDraft(event.target.value)} style=${{width:'100%',minHeight:90,boxSizing:'border-box',resize:'vertical'}}/><div class="row" style=${{justifyContent:'space-between',marginTop:8}}><span class="mu sm">${s.goal.length}/1000</span><button class="btn p" disabled=${s.savingGoal} onClick=${saveGoal}>${s.savingGoal?'Saving…':'Save'}</button></div></div>
      <p class="mu sm" style=${{lineHeight:1.5}}>To answer, the assistant reads your profile summary, saved jobs, repository analyses, CV text and email summaries (never contact details or email text) and sends the relevant parts to your enabled AI providers. It cannot change anything by itself. AI answers can be wrong.</p>
    </div></div></section>`;
}

export { Assist, friendlyTools };
