import { html } from '../lib/html.js';

const Hd=({t,p,children})=>html`<div class="hd"><div><h1>${t}</h1><p>${p}</p></div>${children}</div>`;
const Emp=({t,p,b,on})=>html`<div class="empty"><h3>${t}</h3><p>${p}</p>${b&&html`<button class="btn p" onClick=${on}>${b}</button>`}</div>`;

export { Hd, Emp };
