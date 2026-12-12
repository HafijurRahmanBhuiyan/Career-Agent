# CV management

## Snapshot model and endpoints

A CV is a user-owned snapshot of Career Profile content. Creating or duplicating a CV copies data into its own JSON content, so later profile edits do not change it. `refresh-from-profile` replaces only that content and increments its optimistic version; the CV's title, background, hidden sections, and target job remain unchanged. Users can keep up to 20 CVs. Content is normalized using the profile rules and limited to 200 KB of serialized UTF-8 JSON. All CV responses use `Cache-Control: no-store`.

The authenticated API exposes the following endpoints and success statuses:

| Method | Path | Success |
| --- | --- | ---: |
| GET | `/api/v1/cvs` | 200 |
| POST | `/api/v1/cvs` | 201 |
| POST | `/api/v1/cvs/:id/duplicate` | 201 |
| POST | `/api/v1/cvs/:id/refresh-from-profile` | 200 |
| GET | `/api/v1/cvs/:id` | 200 |
| POST | `/api/v1/cvs/:id/ai-suggestions` | 200 |
| PUT | `/api/v1/cvs/:id` | 200 |
| DELETE | `/api/v1/cvs/:id` | 204 |
| GET | `/api/v1/cvs/:id/pdf` | 200 |

Every route uses the session user as the owner; another user's CV is indistinguishable from a missing CV and returns 404. Writes require the normal Origin and CSRF checks. Create requires an existing profile. PUT fully replaces title, background, hidden sections, target job, and content, with a required version.

## PDF design

The renderer uses PDFKit (MIT): direct PDF drawing provides selectable text, metadata, explicit A4 pagination, and streaming without a browser, HTML conversion, temporary files, or network calls. PDF.js (`pdfjs-dist`, Apache-2.0) is a development dependency used to extract text in tests.

The PDF uses a single column, text only, standard bullets, and the same background-specific section order and section titles as the preview. Empty and hidden sections are omitted. Noto Sans regular, bold, and italic and Noto Sans Bengali regular are bundled from Google Fonts under SIL Open Font License 1.1; the license texts are included beside the font files. Font files are read once at module load and their buffers are registered with each PDF document. Latin and Bengali scripts are supported; other scripts may display missing-glyph boxes. Bengali text uses regular weight because a Bengali bold font is not bundled. Bengali glyphs render correctly, but copy/paste or ATS extraction may reorder vowel signs, so use an English CV for ATS submissions. These static assets are copied to `dist` by the Nest CLI configuration and must be included in deployments.

Mixed-script text is laid out word by word and drawn in script-specific runs. This avoids PDFKit's line breaks at font changes and uses the Latin font for punctuation absent from the Bengali font. Danda, double danda, and Bengali joiners are assigned to Noto Sans Bengali. Right-aligned years and dates are laid out independently; each text draw restores the left-margin cursor so following lines do not drift into the right-hand column. The heading and rule use dark navy, the headline uses teal, and body text uses dark grey.

The PDF and browser preview use different font families and coordinate systems: the PDF uses embedded Noto fonts and A4 points, so line wrapping and spacing can differ slightly from the on-screen preview.

Per-user PDF requests are limited to 10 per minute. At most four renders run at once; queued renders wait up to five seconds. User content is rendered as text and is never interpreted as markup.

## AI improvement and tailoring

`POST /api/v1/cvs/:id/ai-suggestions` accepts `{ "mode": "IMPROVE" | "TAILOR" }` and returns review suggestions only. It never writes the CV, increments its version, changes the profile, or stores model output. Applying selected suggestions in the page updates local CV state and saves through the existing versioned `PUT /api/v1/cvs/:id` autosave.

The provider receives only the CV headline, summary, skills, role/company/description for experience, name/tech stack/description for projects, role/organisation/description for activities, and degree/major for education. TAILOR also sends the CV's job description, which must contain at least 30 nonblank characters. Email, phone, location, URLs, references, achievements, publications, certifications, and the person's name are excluded. The assembled payload is limited to 40 KB. Data is sent to the user's enabled providers and is not written to logs or usage rows.

The model is instructed to preserve facts and language. Server validation accepts only summary, headline, skills order, and descriptions of existing experience, projects, and activities. It rejects unsupported paths, empty targets, unchanged or unsafe text, HTML-like tags, Markdown links, excess length, and newly introduced numbers, URLs, or email addresses. Skills must remain the same case-insensitive multiset. Invalid JSON is retried once, then returns `AI_INVALID_RESPONSE`; invalid individual suggestions are dropped and counted. The route is limited to six requests per user per minute and one concurrent request per user. Existing AI provider, request, daily usage, and fallback limits also apply.

AI never changes the Career Profile. It only proposes changes to the selected CV, and the user reviews each suggestion before applying it.

The current page autosaves edits when the user leaves and on page hide, using a keepalive request for JSON bodies smaller than 60 KB.

Run `npm run cv:sample-pdf` in `backend/` to build the backend and render an English student CV, a mixed English and Bengali professional CV, and a long multi-page CV into `backend/tmp/`. The script prints each output path; these fixtures are development samples and are not used by the app.
