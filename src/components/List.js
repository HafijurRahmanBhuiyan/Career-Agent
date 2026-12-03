import { html } from '../lib/html.js';
import { uid } from '../lib/constants.js';

function List({items,set,make,name,add,fields,empty}){const up=(i,k,v)=>set(items.map((x,j)=>j===i?{...x,[k]:v}:x));
return html`<div>${!items.length&&html`<div class="empty"><h3>${empty[0]}</h3><p>${empty[1]}</p></div>`}
${items.map((e,i)=>html`<div class="ent" key=${e.id}><div class="eh"><b>${name} ${i+1}</b><button class="btn s" onClick=${()=>set(items.filter((_,j)=>j!==i))}>Remove</button></div><div class="fg">${fields(e,(k,v)=>up(i,k,v))}</div></div>`)}
<button class="btn" style=${{marginTop:14}} onClick=${()=>set([...items,{id:uid(),...make}])}>+ ${add}</button></div>`}

export { List };
