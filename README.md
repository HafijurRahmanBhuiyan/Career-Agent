# Career Agent

An AI-powered career management platform: CV maker, GitHub analysis, LinkedIn posts, job discovery, career email management and an AI assistant, all driven by one career profile.

**Status: frontend (step 1).** This folder holds the React frontend with the landing page, Google sign-in and every module screen. AI, job APIs, GitHub, LinkedIn and Gmail integrations arrive with the backend in the next steps. Buttons that need a backend say so on screen.

## Run it on your Mac

1. Install Node.js 20 or newer from https://nodejs.org (check with `node -v`).
2. Open Terminal and go into this folder:
   ```
   cd ~/Downloads/career-agent
   ```
3. Install dependencies and set up your environment file:
   ```
   npm install
   cp .env.example .env
   ```
4. Add your Google client ID to `.env` (see below), then start the app:
   ```
   npm run dev
   ```
   Open http://localhost:5173.

Other commands: `npm run build` (production build in `dist/`), `npm run preview`, `npm run lint`.

## Google sign-in setup

Sign in and sign up use Google Identity Services, so users log in with their real Google/Gmail account.

1. Go to https://console.cloud.google.com and create (or pick) a project.
2. APIs & Services > OAuth consent screen: set the app name and your email, then save.
3. APIs & Services > Credentials > Create credentials > OAuth client ID > Application type **Web application**.
4. Under **Authorized JavaScript origins** add `http://localhost:5173` (and your real domain later).
5. Copy the client ID into `.env`:
   ```
   VITE_GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
   ```
6. Restart `npm run dev`.

While the consent screen is in "Testing" mode, add your own Gmail under **Test users**.

## Security (read this before going live)

The frontend decodes the Google ID token to show the user's name and email and keeps only that profile in the browser. **That is a convenience, not real authentication.** Anyone can edit browser storage. Before storing real user data or calling AI and job APIs, the backend must:

1. Receive the Google ID token (`credential`) from the frontend over HTTPS.
2. Verify its signature, `aud` (your client ID), `iss`, `exp` and `email_verified` using Google's official library.
3. Create the session itself (an `HttpOnly`, `Secure`, `SameSite` cookie) and authorise every API request from that session.

Also: API keys and OAuth tokens must live only on the server (encrypted at rest). Never put secrets in `VITE_*` variables, because Vite ships them to the browser. The client ID is public by design. Publishing to LinkedIn and sending anything externally must always require explicit user approval.

## Project structure

```
src/
  main.js              entry point
  App.js               hash router: landing / sign in / sign up / app
  auth/AuthContext.js  Google sign-in state (user, sign out)
  pages/               Landing, Auth, Shell (sidebar layout) and one file per module
  components/          shared UI: forms, entry lists, CV preview, icons
  lib/                 constants and CV helpers, theme toggle, html helper
  styles.css           design tokens (light and dark) and all styles
```

Components are written with React and `htm` tagged templates instead of JSX. It is plain React underneath, so it can be converted to JSX or TypeScript later without changing behaviour.

## Roadmap

1. Frontend (this step)
2. Backend foundation: auth verification, database, secrets handling
3. Profile and CV Maker APIs (PDF export)
4. AI provider layer with fallback (OpenAI, Gemini, Claude, Groq, Mistral, Cerebras, custom OpenAI-compatible)
5. Job APIs (Adzuna, Arbeitnow, RemoteOK) and matching
6. GitHub, LinkedIn and Gmail OAuth integrations
7. LangGraph career assistant with RAG
