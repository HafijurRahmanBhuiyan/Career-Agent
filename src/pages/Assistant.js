import { useState, useEffect, useRef } from 'react';
import { html } from '../lib/html.js';
import { Hd } from '../components/Common.js';

function Assist(){const [ms,setMs]=useState([{u:0,t:'Hi! Tell me what you want to work on. I can use your profile, CV, repositories and saved jobs once they are connected.'}]),[v,setV]=useState(''),[ty,setTy]=useState(0),ref=useRef();
useEffect(()=>{ref.current&&(ref.current.scrollTop=1e9)},[ms,ty]);
const send=t=>{if(!t.trim())return;setMs(m=>[...m,{u:1,t}]);setV('');setTy(1);setTimeout(()=>{setTy(0);setMs(m=>[...m,{u:0,t:'The AI agent is not connected in this preview. Once the LangGraph backend is live, your answer will appear here.'}])},1100)};
return html`<section><${Hd} t="AI Assistant" p="Ask about jobs, your CV, skill gaps or your next career move."/><div class="g2" style=${{gridTemplateColumns:'2fr 1fr'}}><div class="card chat"><div class="msgs" ref=${ref}>${ms.map((m,i)=>html`<div key=${i} class=${'m '+(m.u?'u':'')}>${m.t}</div>`)}${ty?html`<div class="m dots"><span></span><span></span><span></span></div>`:null}</div>
<div class="row" style=${{margin:'10px 0'}}>${['Review my CV','What skills am I missing?','Plan my next 6 months'].map(x=>html`<button key=${x} class="chip fl" onClick=${()=>send(x)}>${x}</button>`)}</div>
<div class="row" style=${{flexWrap:'nowrap'}}><input aria-label="Message" value=${v} placeholder="Ask anything about your career" onChange=${e=>setV(e.target.value)} onKeyDown=${e=>e.key==='Enter'&&send(v)}/><button class="btn p" onClick=${()=>send(v)}>Send</button></div></div>
<div class="card"><h3>Tools the agent can use</h3><div class="row" style=${{margin:'12px 0'}}>${['Profile','CV','Job search','GitHub','LinkedIn drafts','Inbox summary'].map(x=>html`<span class="chip" key=${x}>${x}</span>`)}</div><p class="mu sm">It never publishes or sends anything without your approval.</p></div></div></section>`}

export { Assist };
