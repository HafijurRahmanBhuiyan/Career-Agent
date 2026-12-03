import { useState } from 'react';
import { html } from '../lib/html.js';

const Chips=({a,set,ph,pro})=>{const [t,setT]=useState(''),[lv,setLv]=useState('Fluent');const add=()=>{const v=t.trim();if(v&&!a.includes(v)){set([...a,pro?v+' ('+lv+')':v])}setT('')};
return html`<div><div class="row"><input style=${{flex:1,minWidth:140}} value=${t} placeholder=${ph} onChange=${e=>setT(e.target.value)} onKeyDown=${e=>e.key==='Enter'&&add()}/>${pro&&html`<select style=${{width:130}} value=${lv} onChange=${e=>setLv(e.target.value)}>${['Native','Fluent','Intermediate','Basic'].map(x=>html`<option key=${x}>${x}</option>`)}</select>`}<button class="btn" onClick=${add}>Add</button></div>
<div class="row" style=${{marginTop:10}}>${a.length?a.map((s,i)=>html`<span class="chip" key=${s}>${s}<b onClick=${()=>set(a.filter((_,j)=>j!==i))}>×</b></span>`):html`<span class="mu sm">Nothing added yet</span>`}</div></div>`};

export { Chips };
