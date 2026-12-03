import { html } from '../lib/html.js';
import { ORD, TT, res, fm } from '../lib/constants.js';

const Lines=({t})=>t?html`<ul>${t.split('\n').filter(Boolean).map((l,i)=>html`<li key=${i}>${l}</li>`)}</ul>`:null;
const Er=({a,c})=>html`<div class="r"><span>${a}</span><span class="d">${c}</span></div>`;
function CV({d}){const L=(a,ks,f)=>{const r=a.filter(e=>ks.some(k=>e[k]));return r.length&&r.map(f)};const ph=(v,t)=>v||html`<span class="ph">${t}</span>`;
const S={summary:d.summary&&html`<p>${d.summary}</p>`,
edu:L(d.edu,['inst','deg','major','year','res'],e=>html`<div class="e" key=${e.id}><${Er} a=${html`<b>${[e.deg,e.major].filter(Boolean).join(', ')||e.level}</b>`} c=${e.year}/><div>${e.inst}${res(e)?' | '+res(e):''}</div>${e.thesis&&html`<div>Thesis: ${e.thesis}</div>`}</div>`),
exp:L(d.exp,['co','role','desc','s'],e=>html`<div class="e" key=${e.id}><${Er} a=${html`<b>${e.role}</b>${e.co?', '+e.co:''}`} c=${[fm(e.s),e.cur?'Present':fm(e.en)].filter(Boolean).join(' - ')}/><div class="mu">${[e.type,e.loc].filter(Boolean).join(' | ')}</div><${Lines} t=${e.desc}/></div>`),
proj:L(d.proj,['name','tech','desc'],e=>html`<div class="e" key=${e.id}><${Er} a=${html`<b>${e.name}</b>${e.tech?' | '+e.tech:''}`} c=${e.link}/><${Lines} t=${e.desc}/></div>`),
skills:d.skills.length&&html`<p>${d.skills.join(', ')}</p>`,
cert:L(d.cert,['name','org'],e=>html`<div class="e" key=${e.id}><${Er} a=${html`<b>${e.name}</b>${e.org?', '+e.org:''}`} c=${e.year}/></div>`),
act:L(d.act,['org','role','desc'],e=>html`<div class="e" key=${e.id}><${Er} a=${html`<b>${e.role}</b>${e.org?', '+e.org:''}`} c=${e.per}/><${Lines} t=${e.desc}/></div>`),
pub:L(d.pub,['name','org'],e=>html`<div class="e" key=${e.id}><${Er} a=${html`<b>${e.name}</b>${e.org?', '+e.org:''}`} c=${e.year}/></div>`),
ach:d.ach&&html`<${Lines} t=${d.ach}/>`,langs:d.langs.length&&html`<p>${d.langs.join(', ')}</p>`,ref:d.ref&&html`<p style=${{whiteSpace:'pre-line'}}>${d.ref}</p>`};
const title=k=>k==='summary'&&d.bg==='student'?'Career Objective':TT[k];
return html`<div id="cvp"><h1>${ph(d.name,'Your name')}</h1><div class="t">${ph(d.title,'Professional title')}</div><div class="c">${[d.email,d.phone,d.loc,d.linkedin,d.github].filter(Boolean).join(' | ')||html`<span class="ph">email | phone | location</span>`}</div>
${ORD[d.bg].filter(k=>S[k]&&!d.hide[k]).map(k=>html`<div key=${k}><h4>${title(k)}</h4>${S[k]}</div>`)}
${!ORD[d.bg].some(k=>S[k]&&!d.hide[k])&&html`<p class="ph" style=${{marginTop:16}}>Fill in your profile and your CV appears here.</p>`}</div>`}

export { CV };
