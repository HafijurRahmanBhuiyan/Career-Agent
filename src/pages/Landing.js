import { html } from '../lib/html.js';
import { Ic } from '../components/Icon.js';
import { toggleTheme } from '../lib/theme.js';

const FEAT = [
  ['file', 'AI CV Maker', 'ATS-friendly layouts for students, graduates and professionals. Tailor one CV to each job description, then download it as a PDF.', 'lg'],
  ['code', 'GitHub Analysis', 'Pick repositories and get a project summary based on the real code, structure and tech stack.', ''],
  ['send', 'LinkedIn Posts', 'Draft from a repository or an idea, then edit and preview. It posts only after you approve.', ''],
  ['job', 'Job Discovery', 'Search Adzuna, Arbeitnow and RemoteOK together. See how well each role fits you and which skills you are missing.', ''],
  ['mail', 'Career Inbox', 'Interview invites, assessments, offers and rejections from Gmail, sorted, with key dates and next actions.', ''],
  ['spark', 'AI Assistant', 'Ask about your next move, review your CV or plan your skills. It knows your profile, and switches to another AI model if one is down.', 'lg'],
];
const STEPS = [
  ['Build your profile', 'Education, experience, projects and goals. Fill it in once.'],
  ['Connect your accounts', 'GitHub, LinkedIn and Gmail, each through its official sign-in.'],
  ['Let the agents prepare', 'CVs, post drafts, job matches and email summaries.'],
  ['Review and approve', 'You decide what gets published or sent.'],
];
const SEC = [
  ['check', 'You approve every post and message', 'Nothing is published or sent until you review it and press approve.'],
  ['lock', 'No new password to remember', 'You sign in with Google. We never see your Google password.'],
  ['shield', 'Keys stay on the server', 'API keys and access tokens are never exposed to your browser.'],
  ['user', 'You stay in control', 'Connect only what you need and disconnect any account at any time.'],
];
const to = (id) => {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
};

export function Landing({ go }) {
  return html`<div class="lp">
    <header class="lp-nav"><div class="wrap">
      <div class="logo" style=${{ cursor: 'pointer', padding: 0 }} onClick=${() => window.scrollTo({ top: 0 })}><i><${Ic} n="trend"/></i>Career Agent</div>
      <nav class="ln" aria-label="Sections"><button onClick=${() => to('features')}>Features</button><button onClick=${() => to('how')}>How it works</button><button onClick=${() => to('security')}>Security</button></nav>
      <div class="sp"></div>
      <button class="lp-ic" aria-label="Switch theme" onClick=${toggleTheme}><${Ic} n="moon"/></button>
      <button class="lp-b o" onClick=${() => go('signin')}>Sign in</button>
      <button class="lp-b y" onClick=${() => go('signup')}>Get started</button>
    </div></header>

    <section class="lp-hero"><div class="wrap">
      <div>
        <h1>Run your whole job search from <em>one place.</em></h1>
        <p class="lead">Build an ATS-ready CV, turn your GitHub projects into LinkedIn posts, find roles that fit, and keep interview emails organised. An AI assistant that knows your profile ties it together.</p>
        <div class="row"><button class="lp-b y" onClick=${() => go('signup')}>Get started<${Ic} n="arrow"/></button><button class="lp-b o" onClick=${() => to('features')}>See what you can do</button></div>
        <p class="small">Sign in with your Google account. Nothing is published or sent without your approval.</p>
      </div>
      <div class="lp-vis" aria-hidden="true">
        <div class="lp-c lp-cv"><b>Your CV</b><small>ATS-friendly layout</small>
          <i class="sk" style=${{ width: '72%', marginTop: 16 }}></i><i class="sk" style=${{ width: '48%' }}></i>
          <div class="tg"><span>Education</span><span>Projects</span><span>Skills</span></div>
          <i class="sk"></i><i class="sk" style=${{ width: '90%' }}></i><i class="sk" style=${{ width: '64%' }}></i><i class="sk" style=${{ width: '80%' }}></i></div>
        <div class="lp-c rw"><span class="ring">Match</span><div><b>Job match</b><small>Skills you have and gaps</small></div></div>
        <div class="lp-c rw"><span class="dot"></span><div><b>Interview invitation</b><small>Date and next action found</small></div></div>
        <div class="lp-c" style=${{ gridColumn: '1 / -1' }}><b>LinkedIn draft</b><small>Ready for your review</small>
          <i class="sk" style=${{ marginTop: 12 }}></i><i class="sk" style=${{ width: '70%' }}></i><button class="lp-ok" tabindex="-1">Approve and publish</button></div>
      </div>
    </div></section>

    <section class="lp-s" id="features"><div class="wrap">
      <h2>Everything for your job search, connected.</h2>
      <p class="sub">One profile feeds every tool, so you never retype your details.</p>
      <div class="lp-bento">${FEAT.map((f) => html`<div key=${f[1]} class=${'lp-f ' + f[3]}><div class="ic"><${Ic} n=${f[0]}/></div><h3>${f[1]}</h3><p>${f[2]}</p></div>`)}</div>
    </div></section>

    <section class="lp-s lp-how" id="how"><div class="wrap">
      <h2>From first sign-in to final approval.</h2>
      <div class="lp-rt">${STEPS.map((s, i) => html`<div key=${s[0]}><i>${i + 1}</i><h3>${s[0]}</h3><p>${s[1]}</p></div>`)}</div>
    </div></section>

    <section class="lp-s lp-sec" id="security"><div class="wrap lp-2">
      <div>
        <h2>Built so you stay in control.</h2>
        <p class="sub">Your career data is personal. The product is designed around that.</p>
        <div class="lp-sl">${SEC.map((s) => html`<div key=${s[1]}><span class="ic"><${Ic} n=${s[0]}/></span><div><h3>${s[1]}</h3><p>${s[2]}</p></div></div>`)}</div>
      </div>
      <div class="lp-c lp-gate" aria-hidden="true"><b>Approve this post?</b><small>It will be published to your LinkedIn profile exactly as shown.</small>
        <i class="sk" style=${{ marginTop: 14 }}></i><i class="sk" style=${{ width: '86%' }}></i><i class="sk" style=${{ width: '60%' }}></i>
        <div class="row" style=${{ marginTop: 14, justifyContent: 'flex-end' }}><span class="lp-g1">Keep editing</span><span class="lp-g2">Approve and publish</span></div></div>
    </div></section>

    <section class="lp-s"><div class="wrap"><div class="lp-cta"><h2 style=${{ maxWidth: 'none' }}>Put your job search on one route.</h2><p class="sub" style=${{ margin: '12px auto 24px' }}>Create your account with Google and start with your profile.</p>
      <div class="row" style=${{ justifyContent: 'center' }}><button class="lp-b d" onClick=${() => go('signup')}>Create your account</button><button class="lp-b l" onClick=${() => go('signin')}>Sign in</button></div></div></div></section>

    <footer class="lp-ft"><div class="wrap row" style=${{ justifyContent: 'space-between' }}><span>© 2026 Career Agent</span><span>AI-powered career management</span></div></footer>
  </div>`;
}
