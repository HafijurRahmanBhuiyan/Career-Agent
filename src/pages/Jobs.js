import { useState } from 'react';
import { html } from '../lib/html.js';
import { Hd, Emp } from '../components/Common.js';
import { Fd, In } from '../components/Form.js';

function Jobs({T}){const [tab,setTab]=useState(0),[k,setK]=useState(''),[ld,setLd]=useState(0),[src,setSrc]=useState(['Adzuna','Arbeitnow','RemoteOK']);
const go=()=>{if(!k.trim())return T('Enter a keyword to search.');setLd(1);setTimeout(()=>setLd(2),1000)};
return html`<section><${Hd} t="Job Discovery" p="Search three sources at once and see how well each role fits you."/><div class="tabs">${['Discover','Saved','Tracking'].map((x,i)=>html`<button key=${x} class=${tab===i?'on':''} onClick=${()=>setTab(i)}>${x}</button>`)}</div>
${tab===0&&html`<div><div class="card"><div class="fg"><${Fd} l="Keywords"><${In} v=${k} on=${setK} p="e.g. React developer"/><//><${Fd} l="Location"><${In} p="City or country"/><//></div><div class="row" style=${{marginTop:14}}>${['Adzuna','Arbeitnow','RemoteOK'].map(s=>html`<button key=${s} class=${'chip fl '+(src.includes(s)?'on':'')} onClick=${()=>setSrc(src.includes(s)?src.filter(x=>x!==s):[...src,s])}>${s}</button>`)}<span style=${{flex:1}}></span><button class="btn p" onClick=${go}>Search jobs</button></div></div>
<div style=${{marginTop:16}}>${ld===1?html`<div><div class="sk"></div><div class="sk"></div><div class="sk"></div></div>`:ld===2?html`<${Emp} t="Job sources are not connected yet" p="Add Adzuna keys and enable the backend to see real results here."/>`:html`<${Emp} t="Search to see matches" p="Each result shows a match score, the skills you have and the ones you still need."/>`}</div></div>`}
${tab===1&&html`<${Emp} t="Nothing saved yet" p="Save jobs from your results to compare them later."/>`}
${tab===2&&html`<div class="kan">${['Saved','Applied','Interview','Offer'].map(x=>html`<div key=${x}><h3>${x}</h3></div>`)}</div>`}</section>`}

export { Jobs };
