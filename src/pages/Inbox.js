import { useState } from 'react';
import { html } from '../lib/html.js';
import { Hd, Emp } from '../components/Common.js';

function Inbox({c,tog}){const [f,setF]=useState('All');return html`<section><${Hd} t="Career Inbox" p="Interview invites, assessments, offers and updates, sorted for you."><button class="btn p" onClick=${()=>tog('gmail')}>${c.gmail?'Disconnect Gmail':'Connect Gmail'}</button><//>
<div class="row" style=${{marginBottom:14}}>${['All','Interviews','Assessments','Offers','Updates','Rejections'].map(x=>html`<button key=${x} class=${'chip fl '+(f===x?'on':'')} onClick=${()=>setF(x)}>${x}</button>`)}</div>
<${Emp} t=${c.gmail?'No career emails yet':'Connect Gmail to start'} p="We only read career-related emails. Dates and required actions are pulled out for you."/></section>`}

export { Inbox };
