import { useState, useEffect, useRef } from 'react';
import { html } from '../lib/html.js';
import { Ic } from '../components/Icon.js';
import { useProfile } from '../api/useProfile.js';
import { toggleTheme } from '../lib/theme.js';
import { Dash } from './Dashboard.js';
import { Assist } from './Assistant.js';
import { Profile } from './Profile.js';
import { CVPage } from './CVPage.js';
import { Gh } from './GitHub.js';
import { Li } from './LinkedIn.js';
import { Jobs } from './Jobs.js';
import { Inbox } from './Inbox.js';
import { Prov } from './Providers.js';
import { getGithubStatus } from '../api/integrations.js';
import { getGmailStatus } from '../api/inbox.js';
import { getLinkedinStatus } from '../api/linkedin.js';

const NAV = [['dashboard', 'home', 'Dashboard'], ['assistant', 'spark', 'AI Assistant'], 'Build', ['profile', 'user', 'Career Profile'], ['cv', 'file', 'CV Maker'], ['github', 'code', 'GitHub Analysis'], ['linkedin', 'send', 'LinkedIn Posts'], 'Search', ['jobs', 'job', 'Job Discovery'], ['inbox', 'mail', 'Career Inbox']];
const PAGES = { dashboard: Dash, assistant: Assist, profile: Profile, cv: CVPage, github: Gh, linkedin: Li, jobs: Jobs, inbox: Inbox, settings: Prov };

export function Shell({ user, signOut, pg, go }) {
  const [c, setC] = useState({ github: 0, linkedin: 0, gmail: 0, ai: 0 });
  const [open, setOpen] = useState(false);
  const [t, setT] = useState('');
  const tm = useRef();
  const T = (m) => { setT(m); clearTimeout(tm.current); tm.current = setTimeout(() => setT(''), 3200); };
  const { data: d, set, status } = useProfile(user.email, T);
  useEffect(() => { getGithubStatus().then((value) => { if (value.connected) setC((p) => ({ ...p, github: 1 })); }).catch(() => {}); getLinkedinStatus().then((value) => { if (value.connected) setC((p) => ({ ...p, linkedin: 1 })); }).catch(() => {}); getGmailStatus().then((value) => { if (value.connected) setC((p) => ({ ...p, gmail: 1 })); }).catch(() => {}); }, []);
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [pg]);
  const tog = (k) => { setC((p) => ({ ...p, [k]: p[k] ? 0 : 1 })); T(c[k] ? 'Disconnected.' : 'Connected in preview. Real OAuth comes with the backend.'); };
  const P = { d, set, c, tog, setConn: (key, value) => setC((p) => ({ ...p, [key]: value ? 1 : 0 })), T, go, ai: () => setC((p) => ({ ...p, ai: 1 })) };
  const Pg = PAGES[pg] || Dash;
  return html`<div>
    <div class="top"><button aria-label="Menu" onClick=${() => setOpen(!open)}><${Ic} n="menu"/></button>Career Agent</div>
    <div class="app"><aside class=${open ? 'o' : ''}>
      <div class="logo"><i><${Ic} n="trend"/></i>Career Agent</div>
      ${NAV.map((n) => typeof n === 'string' ? html`<small key=${n}>${n}</small>` : html`<a key=${n[0]} class=${pg === n[0] ? 'on' : ''} onClick=${() => go(n[0])}><${Ic} n=${n[1]}/>${n[2]}</a>`)}
      <div class="sp"></div>
      <a class=${pg === 'settings' ? 'on' : ''} onClick=${() => go('settings')}><${Ic} n="gear"/>AI Providers</a>
      <a onClick=${toggleTheme}><${Ic} n="moon"/>Switch theme</a>
      <div class="uc"><span class="av">${user.picture ? html`<img src=${user.picture} alt="" referrerpolicy="no-referrer"/>` : user.name[0].toUpperCase()}</span><div class="un"><b>${user.name}</b><small>${user.email}</small></div></div>
      <a onClick=${signOut}><${Ic} n="out"/>Sign out</a>
    </aside>
    <main>${status === 'ready' ? html`<${Pg} ...${P}/>` : html`<section><p class="mu sm">${status === 'loading' ? 'Loading profile…' : 'Could not load your profile. Reload the page to try again.'}</p></section>`}</main></div>
    <div id="toast" role="status" class=${t ? 'on' : ''}>${t}</div></div>`;
}
