# Sales Agent — User Guide, Daily Autonomous Workflow & Windows `.exe` Build Guide

Welcome to **Sales Agent**, an AI-powered B2B lead generation, outreach, Google Meet scheduling, and autonomous follow-up workspace with an inbuilt **PGlite** PostgreSQL database and local system file storage.

---

## 1. Quick Start — How to Use the App

1. **Sign In with Google (10-Hour App Session)**
   - Signing in with Google mints a server-signed **10-hour app session** in memory—keeping the dashboard, leads, local PGlite database, Gmail SMTP/IMAP 60-second auto-reply watcher, AI, and WhatsApp running without hourly logouts.
   - Google Calendar and Google Meet still follow Google's 1-hour token limit; when needed, click **Reconnect Google** in Settings without losing your 10-hour app session.
2. **Step 1 — AI Configuration**
   - Pick your primary AI provider (`gemini`, `openai`, `anthropic`, `groq`, `mistral`, or `openrouter`).
   - Set tone, language, CTA goal, max follow-ups, and follow-up gap days.
   - Keep **Auto-Failover** enabled so the agent switches seamlessly if one AI provider hits a quota limit.
3. **Step 2 — Business Agent**
   - Enter your company website URL to analyze your business summary, services, target audience, pain points, objection handlers, email/WhatsApp templates, and suggested lead queries.
4. **Step 3 — Tool & CRM Setup**
   - Configure **Gmail SMTP** (host, port `465`, user/sender email, signature).
   - Configure **Meta WhatsApp Cloud API** (digits-only Phone Number ID, Business Account ID, Display Name, template name).
   - Configure **Google Calendar & Meet** duration and timezone.
   - Optionally connect a **CRM Webhook URL**.
5. **Settings & Daily Limits**
   - Edit all non-secret configuration fields directly inside **Settings**.
   - Set **daily limits** for AI credits, leads, emails, WhatsApp messages, meetings, and webhooks. The app tracks your exact **AI Credits Used %** and pauses automated actions when a cap is hit.
   - Set your **Admin Email** and **Admin WhatsApp Number** to receive automatic handoff summaries when leads book a Google Meet call.
   - Private credentials (`WHATSAPP_ACCESS_TOKEN`, `GMAIL_SMTP_APP_PASSWORD`, `GEMINI_API_KEY`, etc.) remain server-side only (in AI Studio **Secrets**, or in a local `.env` file for desktop `.exe`).
6. **Lead Generation & Nested Lead Details**
   - Search for real businesses matching your ICP or add leads manually.
   - **Invalid Lead Rule:** Leads with **no website AND no contact details** are automatically excluded.
   - **Website Contact Enrichment:** Leads with a website but missing email, phone, WhatsApp, or social links are scanned automatically across the homepage and up to 2 contact/about pages. You can also click **Enrich from Website** on any Lead Details page.
   - **No-Website Pitch Rule:** Leads with contact details but **no website** are marked **Needs Website** and automatically pitched **Website Development**.
   - **Service Categorization:** Every valid lead is tagged with the best-fitting service category from your Business Agent profile (filterable in the Leads table and editable inside Lead Details).
   - Click any lead row to open its full **Lead Details** page with contact cards, safe social links, inline editor, 4-stage progression stepper, unique campaign generator, outreach/Meet shortcuts, admin summary sender, and activity timeline.
7. **In-App Help Chatbot**
   - Click the floating **Help Guide** button at the bottom-right from any page to ask doubts about setup, troubleshooting, daily Autopilot, storage, or building the `.exe`.

---

## 2. How the Autonomous Agent Works Daily

When **Autopilot** is set to **Autonomous Mode** (default interval: every 30 minutes) — or when you click **Run Cycle Now** — each cycle runs these 7 steps in order:

1. **Daily Reset & Credit Check**
   - Automatically resets daily counters when a new calendar date begins.
   - Verifies remaining daily limits for AI credits %, leads, Gmail emails, WhatsApp messages, meetings, and CRM webhooks.
2. **Fresh Lead Discovery**
   - Runs lead queries from your Business Agent profile for your target region.
3. **Invalid Filtering & Website Enrichment**
   - Drops invalid leads (no website + no contact).
   - Scans websites of incomplete leads to fill missing emails, phone numbers, WhatsApp numbers, and social profiles.
4. **Service Categorization & Website Development Pitch**
   - Assigns each lead a matching service category from your profile.
   - Marks contact-only leads without a website as **Needs Website** and sets their pitch category to **Website Development**.
5. **Unique Campaign Creation & Dispatch**
   - Drafts a unique campaign angle plus tailored Gmail and WhatsApp intro messages for new leads (respecting `recommendedService` and `needsWebsite`) and sends them when live credentials are configured.
6. **Instant Reply Checking (Every 60 Seconds) & Follow-Ups**
   - While open in Test Mode or Autonomous mode, the agent automatically checks Gmail IMAP & WhatsApp replies every **60 seconds** (or immediately via **Check Replies Now**), replies to client questions, and books a Google Meet only when agreed.
   - Outgoing emails default their Reply-To to `GMAIL_SMTP_USER` so replies always reach the monitored inbox.
   - For leads that haven't replied, the agent sends respectful follow-ups past your configured follow-up gap days (up to max follow-ups).
7. **Meeting Conversion → Admin Owner Summary**
   - Whenever a lead books a Google Meet call, generates a concise executive handoff brief (contact details, campaign angle, outreach history, Meet URL, talking points) and sends it to the configured **Admin Email** and **Admin WhatsApp Number**.

---

## 3. Embedded PGlite Database & System File Storage

Sales Agent stores data locally using **PGlite** (an embedded PostgreSQL engine with zero external server required) and saves uploaded/exported files directly on your computer's file system:

| Environment | PGlite Database Folder | System Files Folder |
| --- | --- | --- |
| Dev / Web (`npm run dev`) | `./data/pglite` | `./data/files` |
| Windows `.exe` Desktop App | `%APPDATA%\Sales Agent\SalesAgentData\pglite` | `%APPDATA%\Sales Agent\SalesAgentData\files` |

You can upload, download, and delete brochures, proposals, pitch decks, and CSV exports (up to 5 MB each) directly inside **Documentation → 3. Embedded PGlite Database & System File Storage**.

---

## 4. Build Windows `.exe` & Enhance Code in VS Code

### Prerequisites (on your Windows PC)
- **Node.js 20 LTS or newer**
- **VS Code**
- Optional: A `.env` file containing your private keys (`GEMINI_API_KEY`, `WHATSAPP_ACCESS_TOKEN`, `GMAIL_SMTP_APP_PASSWORD`, etc.)

### Commands to Run in VS Code Terminal

```bash
# 1. Install all dependencies (run once)
npm install

# 2. Run locally while enhancing code
npm run dev

# 3. Build frontend + backend server bundle
npm run build:desktop

# 4. Launch and test the desktop app window with embedded PGlite
npm run desktop:dev

# 5a. Build Windows .exe WITH your local .env bundled (PRIVATE PC ONLY — do not share publicly)
npm run exe:win:with-env

# 5b. Build clean Windows .exe WITHOUT .env (safe to share with clients/others)
npm run exe:win

# Optional: Fast unpacked Windows folder build for quick testing
npm run exe:win:dir
```

After building, find your installer and portable **`.exe`** inside **`release/`** (e.g., `release/Sales-Agent-0.0.0-x64.exe` and the unpacked folder `release/win-unpacked/`).

### Configuring `.env` Secrets for the Installed Windows `.exe`
On first launch, Sales Agent automatically creates `%APPDATA%\Sales Agent\SalesAgentData\pglite` (plus `\files`), initializes all PGlite tables, and copies a starter `.env` into `%APPDATA%\Sales Agent\.env`:
- **Private build (`npm run exe:win:with-env`):** Copies your local `.env` into `resources/.env` inside the `.exe` and seeds `%APPDATA%\Sales Agent\.env` automatically on first start. **Do NOT share or publish this `.exe`**—anyone can extract `.env` from its `resources` folder.
- **Standard build (`npm run exe:win`):** Excludes your real `.env`, seeds a blank template from `.env.example` into `%APPDATA%\Sales Agent\.env`, and also reads a portable `.env` placed right beside `Sales-Agent.exe`.

Example `.env` template (never commit real secrets to Git):
```env
GEMINI_API_KEY=your_gemini_key_here
GMAIL_SMTP_USER=your_gmail_address@gmail.com
GMAIL_SMTP_APP_PASSWORD=your_16_char_google_app_password
GMAIL_SMTP_HOST=smtp.gmail.com
GMAIL_SMTP_PORT=587
WHATSAPP_ACCESS_TOKEN=your_meta_system_user_token_without_quotes
WHATSAPP_PHONE_NUMBER_ID=your_digits_only_phone_number_id
```

---

## 5. Common Troubleshooting

- **WhatsApp: `Invalid OAuth access token - Cannot parse access token`**
  - Replace `WHATSAPP_ACCESS_TOKEN` with a valid Meta Graph API or System User token (usually starts with `EAA`). Do **not** include quotes, spaces, newlines, or leading `Bearer `.
  - Verify Phone Number ID in **Settings** contains digits only.
- **Gmail SMTP fails to connect**
  - Turn on 2-Step Verification on your Google account, generate a 16-character App Password, and save it as `GMAIL_SMTP_APP_PASSWORD`.
- **AI quota/rate limits reached**
  - Keep **Auto-Failover** enabled in AI Configuration and add one or more backup AI keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, or `OPENROUTER_API_KEY`).
- **Missing PGlite files inside the `.exe`**
  - `electron-builder.json` includes `asarUnpack: ["node_modules/@electric-sql/pglite/**/*"]` so PGlite WASM assets load natively from disk. Always build with `npm run exe:win` so both `dist/` and `dist-server/` are freshly compiled.
