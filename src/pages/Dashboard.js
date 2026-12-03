import { html } from '../lib/html.js';
import { Ic } from '../components/Icon.js';

const done=d=>({profile:!!(d.name&&d.title&&d.email&&d.summary&&d.skills.length),cv:!!((d.edu.length||d.exp.length)&&d.summary)});
function Dash({d,c,go}){const dn=done(d),st=[['profile','Profile','user',dn.profile],['cv','CV','file',dn.cv],['github','GitHub','code',c.github],['linkedin','LinkedIn','send',c.linkedin],['inbox','Gmail','mail',c.gmail],['settings','AI key','spark',c.ai]],n=st.filter(x=>x[3]).length;
const f=[d.name,d.title,d.email,d.phone,d.loc,d.summary,d.skills.length,d.edu.length,d.exp.length].filter(Boolean).length,p=Math.round(f/9*100);
return html`<section><div class="hd"><div><h1>Your career, in one place</h1><p>Finish the steps below and Career Agent can build your CV, find matching jobs and keep your inbox organised.</p></div><button class="btn p" onClick=${()=>go('profile')}>Complete profile</button></div>
<div class="card"><div class="row" style=${{justifyContent:'space-between'}}><h2>Setup path</h2><span class="mu">${n} of 6 steps done</span></div><div class="path"><div class="fill" style=${{width:(n?(n-1)/5*83.4:0)+'%'}}></div>${st.map(s=>html`<button key=${s[0]} class=${'nd '+(s[3]?'d':'')} onClick=${()=>go(s[0])}><i><${Ic} n=${s[2]}/></i><span>${s[1]}</span></button>`)}</div></div>
<div class="g3" style=${{marginTop:16}}>${[['cv','file','Write an ATS CV','Tailor it to any job description.'],['jobs','job','Find matching jobs','Adzuna, Arbeitnow and RemoteOK.'],['assistant','spark','Ask the assistant','Skill gaps, planning, interview prep.']].map(x=>html`<div key=${x[0]} class="card qa" onClick=${()=>go(x[0])}><div class="ic"><${Ic} n=${x[1]}/></div><div><h3>${x[2]}</h3><p>${x[3]}</p></div></div>`)}</div>
<div class="card" style=${{marginTop:16}}><div class="row" style=${{justifyContent:'space-between'}}><h2>Profile completeness</h2><b>${p}%</b></div><div class="bar" style=${{marginTop:12}}><b style=${{width:p+'%'}}></b></div></div></section>`}

export { Dash };
