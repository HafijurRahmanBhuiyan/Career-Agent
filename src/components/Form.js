import { html } from '../lib/html.js';

const In=({v,on,p,t='text'})=>html`<input type=${t} value=${v||''} placeholder=${p||''} onChange=${e=>on(e.target.value)}/>`;
const Ta=({v,on,p})=>html`<textarea value=${v||''} placeholder=${p||''} onChange=${e=>on(e.target.value)}/>`;
const Fd=({l,w,children})=>html`<div class=${w?'w':''}><label>${l}</label>${children}</div>`;
const Sel=({v,on,o})=>html`<select value=${v} onChange=${e=>on(e.target.value)}>${o.map(x=>html`<option key=${x}>${x}</option>`)}</select>`;

export { In, Ta, Fd, Sel };
