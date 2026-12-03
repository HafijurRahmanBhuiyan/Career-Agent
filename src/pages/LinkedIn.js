import { useState } from 'react';
import { html } from '../lib/html.js';
import { Hd } from '../components/Common.js';
import { Sel } from '../components/Form.js';

function Li({c,tog,T}){const [t,setT]=useState(''),[m,setM]=useState(0);
return html`<section><${Hd} t="LinkedIn Posts" p="Draft, edit and approve before anything goes live."><button class="btn" onClick=${()=>tog('linkedin')}>${c.linkedin?'Disconnect LinkedIn':'Connect LinkedIn'}</button><//>
<div class="g2"><div class="card"><h2>Draft</h2><label>Tone</label><${Sel} v="Professional" on=${()=>{}} o=${['Professional','Conversational','Technical']}/><label>Post text</label><textarea style=${{minHeight:200}} value=${t} maxLength="3000" placeholder="Write a post, or generate one from a repository" onChange=${e=>setT(e.target.value)}/><div class="row" style=${{justifyContent:'space-between',marginTop:6}}><span class="mu">${t.length} / 3000</span><button class="btn" onClick=${()=>T(c.github?'Pick a repository first. Generation needs the AI backend.':'Connect GitHub first to generate from a repository.')}>Generate from repository</button></div></div>
<div class="card"><h2>Preview</h2><div class="li" style=${{marginTop:12}}>${t||html`<span class="mu">Your post preview appears here.</span>`}</div><div style=${{marginTop:14}}><button class="btn p" onClick=${()=>!t.trim()?T('Write or generate a post first.'):!c.linkedin?T('Connect LinkedIn first.'):setM(1)}>Review and publish</button></div></div></div>
${m?html`<div class="md"><div class="card"><h2>Approve this post?</h2><p class="mu" style=${{margin:'8px 0 14px'}}>It will be published to your LinkedIn profile exactly as shown.</p><div class="li" style=${{minHeight:60,maxHeight:200,overflow:'auto'}}>${t}</div><div class="row" style=${{marginTop:16,justifyContent:'flex-end'}}><button class="btn" onClick=${()=>setM(0)}>Keep editing</button><button class="btn p" onClick=${()=>{setM(0);T('Approved. Publishing is wired to the LinkedIn API in the backend step.')}}>Approve and publish</button></div></div></div>`:null}</section>`}

export { Li };
