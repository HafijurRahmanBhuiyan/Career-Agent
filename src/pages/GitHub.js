import { html } from '../lib/html.js';
import { Hd, Emp } from '../components/Common.js';

function Gh({c,tog}){return html`<section><${Hd} t="GitHub Analysis" p="Turn real repositories into project summaries and LinkedIn posts."/><div class="g2"><div class="card"><h2>Repositories</h2><div style=${{marginTop:12}}><${Emp} t=${c.github?'GitHub connected':'No GitHub account connected'} p=${c.github?'Your repositories will be listed here so you can pick which ones to analyse.':'Connect with OAuth, then choose which repositories to import.'} b=${c.github?'Disconnect':'Connect GitHub'} on=${()=>tog('github')}/></div></div>
<div class="card"><h2>What gets analysed</h2><div style=${{marginTop:12,display:'grid',gap:12}}>${['Structure and key files','Languages, frameworks and tooling','Architecture and features','Summary and post draft for your review'].map((x,i)=>html`<div class="row" key=${x}><span class="chip">${i+1}</span>${x}</div>`)}</div><p class="mu sm" style=${{marginTop:14}}>Only repositories you select are read. Nothing is published without your approval.</p></div></div></section>`}

export { Gh };
