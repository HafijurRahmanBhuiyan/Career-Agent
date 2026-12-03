import { useState } from 'react';
import { html } from '../lib/html.js';
import { Fd, In, Ta, Sel } from '../components/Form.js';
import { List } from '../components/List.js';
import { Chips } from '../components/Chips.js';
import { eduF, expF, projF, certF, actF, pubF } from '../components/fields.js';
import { BG } from '../lib/constants.js';

function Profile({d,set,go}){const [tab,setTab]=useState(0);const TB=['Personal','Education','Experience','Projects','Skills and more'];
return html`<section><div class="hd"><div><h1>Career Profile</h1><p>Fill in once. Your CV, job matching and posts all read from here.</p></div><button class="btn p" onClick=${()=>go('cv')}>Preview CV</button></div>
<div class="tabs">${TB.map((t,i)=>html`<button key=${t} class=${tab===i?'on':''} onClick=${()=>setTab(i)}>${t}</button>`)}</div>
<div class="card">
${tab===0&&html`<div class="fg"><${Fd} l="I am a" w=${1}><${Sel} v=${BG[d.bg][0]} on=${v=>set('bg',Object.keys(BG).find(k=>BG[k][0]===v))} o=${Object.values(BG).map(x=>x[0])}/><div class="tip" style=${{marginTop:10,marginBottom:0}}>${BG[d.bg][1]}</div><//>
<${Fd} l="Full name"><${In} v=${d.name} on=${v=>set('name',v)}/><//><${Fd} l="Professional title"><${In} v=${d.title} on=${v=>set('title',v)} p="e.g. Marketing Executive"/><//>
<${Fd} l="Email"><${In} t="email" v=${d.email} on=${v=>set('email',v)}/><//><${Fd} l="Phone"><${In} v=${d.phone} on=${v=>set('phone',v)}/><//>
<${Fd} l="Location"><${In} v=${d.loc} on=${v=>set('loc',v)} p="City, Country"/><//><${Fd} l="LinkedIn"><${In} v=${d.linkedin} on=${v=>set('linkedin',v)} p="linkedin.com/in/..."/><//>
<${Fd} l="GitHub or portfolio"><${In} v=${d.github} on=${v=>set('github',v)}/><//>
<${Fd} l=${d.bg==='student'?'Career objective':'Professional summary'} w=${1}><${Ta} v=${d.summary} on=${v=>set('summary',v)} p="2 to 3 lines: who you are, what you are good at, what you want next"/><//></div>`}
${tab===1&&html`<div><p class="mu sm">Add every level you completed. Fields change to match the level.</p><${List} items=${d.edu} set=${v=>set('edu',v)} name="Education" add="Add education" make=${{level:'Bachelor'}} fields=${eduF} empty=${['No education added','Start with your most recent degree.']}/></div>`}
${tab===2&&html`<div><p class="mu sm">Include internships, part-time jobs and freelance work too.</p><${List} items=${d.exp} set=${v=>set('exp',v)} name="Experience" add="Add work experience" make=${{type:'Full-time'}} fields=${expF} empty=${['No experience added','Fresh graduate? Skip this or add internships and projects instead.']}/></div>`}
${tab===3&&html`<div><div class="tip">Optional. Useful for CSE and engineering students, and for anyone with academic, case-study or portfolio work.</div><${List} items=${d.proj} set=${v=>set('proj',v)} name="Project" add="Add project" make=${{}} fields=${projF} empty=${['No projects added','You can leave this empty.']}/></div>`}
${tab===4&&html`<div><h3>Skills</h3><div style=${{marginTop:8}}><${Chips} a=${d.skills} set=${v=>set('skills',v)} ph="e.g. Excel, Financial Modelling, React"/></div>
<h3 style=${{marginTop:22}}>Languages</h3><div style=${{marginTop:8}}><${Chips} a=${d.langs} set=${v=>set('langs',v)} ph="e.g. English" pro=${1}/></div>
<h3 style=${{marginTop:22}}>Certifications</h3><${List} items=${d.cert} set=${v=>set('cert',v)} name="Certification" add="Add certification" make=${{}} fields=${certF} empty=${['None added','Courses, licences and training count.']}/>
<h3 style=${{marginTop:22}}>Activities and volunteering</h3><${List} items=${d.act} set=${v=>set('act',v)} name="Activity" add="Add activity" make=${{}} fields=${actF} empty=${['None added','Clubs, leadership roles, volunteering.']}/>
<h3 style=${{marginTop:22}}>Publications and research</h3><${List} items=${d.pub} set=${v=>set('pub',v)} name="Publication" add="Add publication" make=${{}} fields=${pubF} empty=${['None added','Mostly for MSc, MPhil and PhD profiles.']}/>
<${Fd} l="Achievements and awards (one per line)"><${Ta} v=${d.ach} on=${v=>set('ach',v)}/><//><${Fd} l="References (optional)"><${Ta} v=${d.ref} on=${v=>set('ref',v)} p="Name, position, contact. Or leave empty."/><//></div>`}
</div></section>`}

export { Profile };
