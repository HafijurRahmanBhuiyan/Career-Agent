import { useState } from 'react';
import { html } from '../lib/html.js';
import { Hd } from '../components/Common.js';
import { Fd, In } from '../components/Form.js';
import { uid } from '../lib/constants.js';

const BUILT=['Anthropic Claude','OpenAI','Google Gemini','Groq','Mistral','Cerebras'];
function Prov({T,ai}){const [P,setP]=useState(BUILT.map((n,i)=>({id:n,name:n,on:i<3,key:0}))),[sel,setSel]=useState(BUILT[0]),[k,setK]=useState(''),[cu,setCu]=useState({name:'',url:'',model:'',key:''});
const mv=(i,j)=>{const a=[...P];[a[i],a[j]]=[a[j],a[i]];setP(a)},upd=(id,o)=>setP(P.map(p=>p.id===id?{...p,...o}:p)),sc=(o)=>setCu({...cu,...o});
const saveKey=()=>{if(!k.trim())return T('Paste an API key first.');upd(sel,{key:1,on:true});setK('');ai();T('Key accepted in preview. It is not stored anywhere.')};
const addCu=()=>{const n=cu.name.trim();if(!n)return T('Give the provider a name.');if(P.some(p=>p.name.toLowerCase()===n.toLowerCase()))return T('A provider with this name already exists.');if(!/^https?:\/\/.+/.test(cu.url.trim()))return T('Enter the API base URL, starting with https://');if(!cu.key.trim())return T('Paste the API key.');
setP([...P,{id:uid(),name:n,custom:1,on:true,key:1,url:cu.url.trim(),model:cu.model.trim()}]);setCu({name:'',url:'',model:'',key:''});ai();T(n+' added. Key accepted in preview, not stored.')};
return html`<section><${Hd} t="AI Providers" p="If the first model fails, the next one takes over. Reorder to set priority, or add your own provider."/>
<div class="g2"><div class="card"><h2>Fallback order</h2><p class="mu sm" style=${{marginTop:4}}>Providers that are switched off or have no key are skipped.</p>
${P.map((p,i)=>html`<div class="prov" key=${p.id} style=${{flexWrap:'wrap'}}><span class="chip">${i+1}</span><b style=${{minWidth:120}}>${p.name}${p.custom?html` <span class="chip" style=${{marginLeft:6}}>Custom</span>`:null}<div class="mu" style=${{fontSize:12,fontWeight:400}}>${p.key?'Key saved':'No key yet'}${p.model?' | '+p.model:''}</div></b>
<label style=${{margin:0,fontWeight:400,display:'flex',gap:6,alignItems:'center'}}><input type="checkbox" checked=${p.on} onChange=${e=>upd(p.id,{on:e.target.checked})}/>Use</label>
<button class="btn s" disabled=${!i} onClick=${()=>mv(i,i-1)}>Up</button><button class="btn s" disabled=${i===P.length-1} onClick=${()=>mv(i,i+1)}>Down</button>
${p.custom?html`<button class="btn s" onClick=${()=>setP(P.filter(x=>x.id!==p.id))}>Remove</button>`:null}</div>`)}</div>
<div style=${{display:'grid',gap:16,alignContent:'start'}}>
<div class="card"><h2>Add an API key</h2><label>Provider</label><select value=${sel} onChange=${e=>setSel(e.target.value)}>${P.map(p=>html`<option key=${p.id} value=${p.id}>${p.name}</option>`)}</select><label>API key</label><input type="password" autocomplete="off" value=${k} placeholder="Paste key" onChange=${e=>setK(e.target.value)}/><button class="btn p" style=${{marginTop:12}} onClick=${saveKey}>Save key</button><p class="mu sm" style=${{marginTop:12}}>Keys are encrypted on the server and never shown again after saving.</p></div>
<div class="card"><h2>Add a custom provider</h2><p class="mu sm" style=${{marginTop:4}}>Works with any OpenAI-compatible API, such as OpenRouter or OmniRoute.</p>
<div class="row" style=${{marginTop:10}}><button class="chip fl" onClick=${()=>sc({name:'OpenRouter',url:'https://openrouter.ai/api/v1'})}>OpenRouter</button><button class="chip fl" onClick=${()=>sc({name:'OmniRoute'})}>OmniRoute</button></div>
<div class="fg"><${Fd} l="Provider name"><${In} v=${cu.name} on=${v=>sc({name:v})} p="e.g. OpenRouter"/><//><${Fd} l="Model (optional)"><${In} v=${cu.model} on=${v=>sc({model:v})} p="Model ID"/><//>
<${Fd} l="API base URL" w=${1}><${In} v=${cu.url} on=${v=>sc({url:v})} p="https://.../v1"/><//>
<${Fd} l="API key" w=${1}><input type="password" autocomplete="off" value=${cu.key} placeholder="Paste key" onChange=${e=>sc({key:e.target.value})}/><//></div>
<button class="btn p" style=${{marginTop:14}} onClick=${addCu}>Add provider</button></div></div></div></section>`}

export { Prov };
