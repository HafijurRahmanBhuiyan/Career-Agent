import { html } from '../lib/html.js';
import { Fd, In, Ta, Sel } from './Form.js';
import { LV, BD, OA, SC } from '../lib/constants.js';

const eduF=(e,u)=>{const b=BD.includes(e.level),o=OA.includes(e.level),hi=['Master','MBA / EMBA','PhD'].includes(e.level);return html`
<${Fd} l="Level"><${Sel} v=${e.level} on=${v=>u('level',v)} o=${LV}/><//>
<${Fd} l="Institute"><${In} v=${e.inst} on=${v=>u('inst',v)} p="School, college or university"/><//>
<${Fd} l=${b?'Board':o?'Exam body':'Degree'}><${In} v=${e.deg} on=${v=>u('deg',v)} p=${b?'e.g. Dhaka Board':o?'Cambridge / Edexcel':e.level==='Diploma'?'e.g. Diploma in Engineering':e.level==='Bachelor'?'e.g. B.Sc., BBA, BA':e.level==='PhD'?'Ph.D.':'e.g. M.Sc., MBA, MA'}/><//>
<${Fd} l=${b?'Group':o?'Subjects':'Major / concentration'}>${b?html`<${Sel} v=${e.major||'Science'} on=${v=>u('major',v)} o=${['Science','Commerce','Humanities']}/>`:html`<${In} v=${e.major} on=${v=>u('major',v)} p=${o?'e.g. Maths, Physics, Chemistry':'e.g. Computer Science, Finance'}/>`}<//>
<${Fd} l="Passing year"><${In} t="number" v=${e.year} on=${v=>u('year',v)} p="e.g. 2024"/><//>
<${Fd} l=${b?'GPA (out of 5.00)':o?'Grades':'Result'}>${!b&&!o?html`<div class="row" style=${{flexWrap:'nowrap'}}><${Sel} v=${e.scale||SC[0]} on=${v=>u('scale',v)} o=${SC}/><${In} v=${e.res} on=${v=>u('res',v)} p="e.g. 3.80"/></div>`:html`<${In} v=${e.res} on=${v=>u('res',v)} p=${b?'e.g. 5.00':'e.g. 5A*, 3A'}/>`}<//>
${hi&&html`<${Fd} l="Thesis / research topic (optional)" w=${1}><${In} v=${e.thesis} on=${v=>u('thesis',v)}/><//>`}`};
const expF=(e,u)=>html`<${Fd} l="Company"><${In} v=${e.co} on=${v=>u('co',v)}/><//><${Fd} l="Designation"><${In} v=${e.role} on=${v=>u('role',v)}/><//>
<${Fd} l="Type"><${Sel} v=${e.type||'Full-time'} on=${v=>u('type',v)} o=${['Full-time','Part-time','Internship','Freelance','Contract']}/><//><${Fd} l="Location"><${In} v=${e.loc} on=${v=>u('loc',v)} p="City, Country or Remote"/><//>
<${Fd} l="Start date"><${In} t="month" v=${e.s} on=${v=>u('s',v)}/><//><${Fd} l="End date"><input type="month" value=${e.en||''} disabled=${e.cur} onChange=${x=>u('en',x.target.value)}/><label style=${{fontWeight:400}}><input type="checkbox" checked=${!!e.cur} onChange=${x=>u('cur',x.target.checked)}/> I currently work here</label><//>
<${Fd} l="Description (one achievement per line)" w=${1}><${Ta} v=${e.desc} on=${v=>u('desc',v)}/><//>`;
const projF=(e,u)=>html`<${Fd} l="Project name"><${In} v=${e.name} on=${v=>u('name',v)}/><//><${Fd} l="Tech stack"><${In} v=${e.tech} on=${v=>u('tech',v)} p="e.g. React, Node.js, PostgreSQL"/><//><${Fd} l="Link (GitHub or live)" w=${1}><${In} v=${e.link} on=${v=>u('link',v)}/><//><${Fd} l="Description (one point per line)" w=${1}><${Ta} v=${e.desc} on=${v=>u('desc',v)}/><//>`;
const certF=(e,u)=>html`<${Fd} l="Certification"><${In} v=${e.name} on=${v=>u('name',v)}/><//><${Fd} l="Issuer"><${In} v=${e.org} on=${v=>u('org',v)}/><//><${Fd} l="Year"><${In} v=${e.year} on=${v=>u('year',v)}/><//>`;
const actF=(e,u)=>html`<${Fd} l="Organisation / club"><${In} v=${e.org} on=${v=>u('org',v)}/><//><${Fd} l="Role"><${In} v=${e.role} on=${v=>u('role',v)}/><//><${Fd} l="Period"><${In} v=${e.per} on=${v=>u('per',v)} p="e.g. 2022 - 2023"/><//><${Fd} l="What you did" w=${1}><${Ta} v=${e.desc} on=${v=>u('desc',v)}/><//>`;
const pubF=(e,u)=>html`<${Fd} l="Title" w=${1}><${In} v=${e.name} on=${v=>u('name',v)}/><//><${Fd} l="Journal / conference"><${In} v=${e.org} on=${v=>u('org',v)}/><//><${Fd} l="Year"><${In} v=${e.year} on=${v=>u('year',v)}/><//>`;

export { eduF, expF, projF, certF, actF, pubF };
