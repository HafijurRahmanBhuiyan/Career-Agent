# AI Career Assistant

The assistant offers career guidance from user-owned profile, CV, job, repository, inbox summary and LinkedIn draft data. It saves chats and settings, but it never performs actions. It can return a validated proposal; the user must click its button, which calls an existing guarded endpoint.

## LangGraph.js verification (2026-12-25)

The current official npm release checked for this implementation was `@langchain/langgraph` 1.8.2. This repository pins it at 1.8.2. The repository already pins `@langchain/core` 1.5.2; LangGraph's published peer range includes that version. Official references: [LangGraph.js package](https://www.npmjs.com/package/%40langchain/langgraph), [LangGraph.js low-level concepts](https://github.com/langchain-ai/langgraphjs/blob/main/docs/docs/concepts/low_level.md), [StateGraph API](https://langchain-ai.github.io/langgraphjs/reference/classes/langgraph.StateGraph.html), [LangGraph.js releases](https://github.com/langchain-ai/langgraphjs/releases).

The installed API defines state with `Annotation.Root`, constructs a `StateGraph`, and supports plain synchronous or asynchronous node functions. The graph uses `START`, `END`, `addNode`, `addEdge`, `addConditionalEdges`, and `compile`; `invoke(input, { recursionLimit })` sets its runtime recursion cap. The repository runs Node 24 and Jest 30 with ESM enabled through `node --experimental-vm-modules`; the LangGraph ESM package is compatible with that environment. The graph does not use a LangChain model: model requests go only through `AiService.generate` with feature `assistant`.

## Flow and state

`HTTP chat -> validate session, Origin, CSRF and limits -> rebuild bounded conversation window -> LangGraph agent -> read-only tools -> agent -> finalize -> save both messages in one transaction`

The state tracks user id, current text, bounded history, tool results for this request, step and tool counters, tools used, answer, proposed actions, and job pairs returned by search tools. The graph has `agent`, `tools`, and `finalize` nodes. The recursion limit is set above the maximum configured agent/tool path.

The protocol is one JSON object, either `{"type":"tools","calls":[{"tool":"name","args":{}}]}` or `{"type":"final","answer":"...","actions":[]}`. The model is instructed to put line breaks as `\n` inside JSON strings, keep tool requests short, keep the answer under 1500 characters, and emit nothing outside the JSON object. Parsing is tolerant (`backend/src/common/model-json.ts`, shared extractor): BOM/think blocks are removed, fenced JSON is accepted, the first balanced top-level object is extracted with a string-aware scanner, raw control chars inside strings are repaired, and trailing commas are removed. Invalid JSON gets one corrective retry (reason-aware: truncated vs invalid JSON) and then returns `AI_INVALID_RESPONSE`. If a reply contains no JSON object at all (`no_json_object`), is at least 20 chars, does not start with `{`/`[`/fence, and no tool request is pending (first step or after tool results), it is accepted as a plain-text final answer with no actions after the normal answer sanitizer. Replies that start with `{` but fail to parse remain invalid. At most three calls run in parallel per agent response; request-wide limit is separate.

## Read-only tool catalog

Tool arguments are validated with strict Zod schemas. Unknown tools or invalid arguments return fixed error codes. Output is scrubbed, capped by `ASSISTANT_TOOL_OUTPUT_CHARS`, and list items are removed from the end when needed; it never stores tool output in conversation rows.

| Tool | Output |
|---|---|
| `get_profile` | Whitelisted headline, background, summary, skills, languages, education, experience, projects, certifications, activities, publications, achievements and career goal. |
| `list_cvs` | CV id, title, background and update time. |
| `get_cv` | One CV's content and target job, excluding contact details and references. |
| `search_jobs` | Up to eight public job results with title, employer, location, salary, date, URL, score, skills, reasons and a 300-character description. |
| `list_saved_jobs` | Saved job title, employer, status, notes length, source and external id; notes are excluded. |
| `get_job` | User-saved snapshot with description capped at 1500 characters. |
| `skill_gap` | Dictionary-derived required, matched, missing, profile-only skills and coverage. |
| `list_repo_analyses` | Repository name, language, analysis time, 200-character summary and technologies. |
| `get_repo_analysis` | The user's stored analysis result for one owned repository. |
| `list_inbox` | Category, company, summary, action flag, verbatim important-date text and receive time; no sender or subject. |
| `list_linkedin_drafts` | Status, AI-generated flag and first 120 characters. |
| `search_my_data` | Up to ten keyword matches across user-owned analysis, jobs, CV summaries, inbox summaries and LinkedIn drafts; query `%`, `_` and backslash characters are escaped. |

Tool output excludes the user's name, email, phone, address/location, social and portfolio URLs, references, tokens, email bodies and ciphertext. Generic email and phone patterns plus exact profile contact values are scrubbed. Public job and repository URLs may be included. The dictionary is a deterministic, documented list and cannot identify skills outside its entries.

## Proposed action safety

The server accepts only `OPEN_PAGE`, `ANALYZE_REPO`, `DRAFT_LINKEDIN_FROM_REPO`, and `SAVE_JOB`, rejects extra fields and more than four actions, and verifies repository ownership and analysis where required. A save proposal must refer to a job returned by `search_jobs` or `get_job` in the same request. The server generates labels and ignores model labels. The assistant response does not execute any proposal. UI buttons require a second click and then invoke the existing guarded route.

## Limits, persistence and privacy

Defaults are 4 agent steps, 6 tool calls, 90 seconds total, 6 chats per minute per user through Redis, 8 history messages, and 4000 output characters per tool. Conversations are capped at 50 per user and 200 messages each. The user text and assistant answer are saved together only after a successful graph run. The first message supplies a cleaned 60-character title. Logs contain a request id, counts, tool names and outcome only.

There is no LangGraph checkpointer: conversation rows are the source of truth, and each request rebuilds its short history window. A checkpointer could help if durable graph interrupts or multi-step work must resume across requests. There is no RAG or embedding index because the current information is small, structured and user-scoped. `search_my_data` provides keyword lookup. Consider pgvector plus an embedding provider when the user's corpus is large enough that keyword search misses semantically related records and an indexing/deletion lifecycle is justified.

The assistant sends only prompt/history plus the relevant tool outputs through `AiService.generate`, so provider fallback, usage accounting, per-user AI limits, and provider timeouts continue to apply. Job descriptions, analysis text and email summaries are treated as untrusted data. Contact fields and raw email content are not sent by tools.

## Client state

`src/api/assistantStore.js` is a small framework-free module singleton (subscribe/getState + actions) so assistant UI state survives route changes that unmount the page. It keeps conversations, per-conversation message cache, pending send, draft, notice, and goal in memory only; the in-flight `send()` promise is not tied to a React component and updates the correct conversation cache when it resolves. Only the current conversation id is persisted in `sessionStorage` (`assistant.currentConversationId`) so a full reload can restore the same chat; chat messages, drafts, and tool/output content are never stored in localStorage/sessionStorage. On init the store opens the remembered conversation if it still exists, otherwise the most recent conversation; "New chat" stays empty until send. If a new chat completes after the user navigated to another conversation, the answer is cached/listed for that new conversation without hijacking the current view.

## Progressive streaming (verified 2026-12-27)

`POST /api/v1/assistant/chat/stream` uses the same session, Origin, CSRF, validation and rate/limit checks as `POST /api/v1/assistant/chat`, then takes over the raw Fastify reply with `reply.hijack()`. Official Fastify [Reply docs](https://fastify.dev/docs/latest/Reference/Reply/) (checked 2026-12-27) state that hijacking skips remaining lifecycle hooks including `onSend`; the writer therefore copies the existing security and `X-Request-Id` headers manually and sets `content-type: text/event-stream; charset=utf-8`, `cache-control: no-store`, `x-accel-buffering: no`, and `connection: keep-alive`. No compression plugin (`@fastify/compress` or similar) is installed in the backend, so nothing buffers the SSE stream. Vite's dev proxy (`vite.config.js`: `/api` -> `http://127.0.0.1:3000`, `changeOrigin: true`) passes the stream through unbuffered, confirmed with a manual curl through port 5173 showing incremental events.

All pre-hijack rejections stay ordinary JSON envelopes. SSE events are `start`, `status` (`thinking`/`tools`/`writing`), `delta`, `reset`, `done` (the same saved conversation payload as non-streaming), and `error`, plus a comment heartbeat every `ASSISTANT_STREAM_HEARTBEAT_MS` (default 15000, range 5000–120000). The browser's `src/api/sse.js` is a pure SSE parser; `sendAssistantMessageStream` falls back to non-streaming when `ReadableStream` is unavailable or the endpoint answers with a non-event-stream error (404/405/JSON). The final answer is sanitized with the same rules as `cleanAssistantAnswer`, holds back incomplete markdown links/tags, and emits only top-level final `answer` text (never tool-request JSON or leading `<think>` blocks); `done` remains authoritative. A client disconnect does not cancel generation or the single-transaction save, and the lock/limiter is released in `finally`.

Streaming provider and usage contracts are recorded in [AI providers](ai-providers.md#assistant-streaming-verified-2026-12-27). Logs contain only `{requestId, steps, toolCalls, toolsUsed, outcome, deltas, clientClosed}` — never prompts, message text, tool output, or deltas' content.
