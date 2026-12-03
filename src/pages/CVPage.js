import { useState } from 'react';
import { html } from '../lib/html.js';
import { Ta, Sel } from '../components/Form.js';
import { CV } from '../components/CV.js';
import { BG, ORD, TT } from '../lib/constants.js';

function CVPage({d,set,T}){const [jd,setJd]=useState('');
return html`<section><div class="hd"><div><h1>CV Maker</h1><p>Your CV updates as you edit your profile. Choose what to show and how to order it.</p></div><div class="row"><button class="btn" onClick=${()=>T('AI improvement needs the backend and an API key. Coming in the next step.')}>Improve with AI</button><button class="btn p" onClick=${()=>{if(!d.name)return T('Add your name in Career Profile first.');try{print()}catch{T('Open this page in its own tab to save as PDF.')}}}>Download PDF</button></div></div>
<div class="cvw"><div class="card"><label style=${{marginTop:0}}>Background</label><${Sel} v=${BG[d.bg][0]} on=${v=>set('bg',Object.keys(BG).find(k=>BG[k][0]===v))} o=${Object.values(BG).map(x=>x[0])}/>
<label>Sections shown</label><div class="row">${ORD[d.bg].map(k=>html`<button key=${k} class=${'chip fl '+(d.hide[k]?'':'on')} onClick=${()=>set('hide',{...d.hide,[k]:!d.hide[k]})}>${TT[k]}</button>`)}</div>
<label>Tailor to a job description</label><${Ta} v=${jd} on=${setJd} p="Paste the job description"/><button class="btn p" style=${{marginTop:10}} onClick=${()=>T(jd.trim()?'Tailoring runs on the AI backend. Coming in the next step.':'Paste a job description first.')}>Tailor CV to this job</button></div><${CV} d=${d}/></div></section>`}

export { CVPage };
