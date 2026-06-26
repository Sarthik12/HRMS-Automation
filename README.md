Let me read the full MEMORY.md and TOOLS.md to understand the current HRMS pipeline before answering.Now let me read the full MEMORY.md sections about the HRMS pipeline and the existing hr-bot code to understand the current architecture.Now let me look at the key scripts to understand the current architecture:Now I have a thorough understanding of the current HRMS pipeline. Let me provide the full explanation.

agent: Jarvis -> sarthik

# HRMS Workflow Using Vercel API — Full Explanation

## Current Architecture (Local Machine)

Right now, your HRMS pipeline runs **entirely on your local Mac**:

```
📧 Gmail IMAP (hrms.matlabinfotech.com)
    │
    ▼
email-processor.py (Python — local cron every 5 min)
    │  Checks IMAP INBOX, downloads PDF/DOCX attachments
    │  Extracts text from resumes
    ▼
email-hrms-ingestor.mjs (Node.js — local cron every 5 min)
    │  AI extraction via Ollama (deepseek-v4-flash)
    │  Creates Job Applicant in Frappe HRMS
    │  Uploads resume, sends confirmation email
    ▼
Frappe HRMS (hrms.matlabinfotech.com — cloud)
    │  Job Applicant doctype
    │  Status: Open → Qualified → Accepted/Rejected
    ▼
Slack Notifications (#hrms-pipeline, #hrms-interview)
    │  qualified-slack-notifier.mjs
    │  interview-email-sender.mjs
    │  rejection-email-sender.mjs
    ▼
Jarvis (OpenClaw — local)
    │  Reads Slack thread replies
    │  Processes CASE 1-8 structured replies
    │  Updates Frappe records
```

**Problems with this architecture:**
1. **Your Mac must stay on 24/7** — if it sleeps, the pipeline stops
2. **No scalability** — all processing is single-threaded on one machine
3. **Ollama dependency** — AI extraction runs locally, consumes CPU/RAM
4. **No redundancy** — if the Mac crashes, everything goes down

---

## Vercel API Architecture (Proposed)

Vercel can host **serverless functions** (Node.js) that run on-demand. Here's how to migrate:

```
📧 Gmail IMAP
    │
    ▼
┌─────────────────────────────────────────────────────┐
│                  VERCEL (Serverless)                 │
│                                                      │
│  Cron Job (Vercel Cron Jobs)                         │
│  ┌──────────────────────────────────────────────┐   │
│  │  /api/cron/email-ingest                       │   │
│  │  • Connects to IMAP (via node-imap)           │   │
│  │  • Downloads attachments to /tmp              │   │
│  │  • Extracts text (pdf-parse, mammoth)         │   │
│  │  • Calls AI extraction API (OpenAI/Groq/etc)  │   │
│  │  • Creates applicant in Frappe HRMS           │   │
│  │  • Sends confirmation email (nodemailer)      │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ┌──────────────────────────────────────────────┐   │
│  │  /api/cron/qualified-notifier                 │   │
│  │  • Fetches Qualified applicants from Frappe  │   │
│  │  • Posts to Slack #hrms-pipeline              │   │
│  │  • Marks custom_qualified_notified = 1        │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ┌──────────────────────────────────────────────┐   │
│  │  /api/cron/interview-email-sender             │   │
│  │  • Fetches Accepted applicants with dates     │   │
│  │  • Sends interview confirmation emails         │   │
│  │  • Marks custom_interview_email_sent = 1      │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ┌──────────────────────────────────────────────┐   │
│  │  /api/cron/rejection-email-sender            │   │
│  │  • Fetches Rejected applicants              │   │
│  │  • Sends rejection emails                    │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ┌──────────────────────────────────────────────┐   │
│  │  /api/slack/interaction                       │   │
│  │  • Receives Slack slash commands / webhooks   │   │
│  │  • Processes structured replies (CASE 1-8)    │   │
│  │  • Updates Frappe records                     │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ┌──────────────────────────────────────────────┐   │
│  │  /api/health                                  │   │
│  │  • Health check endpoint                     │   │
│  │  • Returns pipeline status                   │   │
│  └──────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────┘
    │
    ▼
Frappe HRMS (hrms.matlabinfotech.com — unchanged)
    │
    ▼
Slack (unchanged)
```

---

## Step-by-Step Migration Plan

### 1. Project Structure

```
hr-bot-vercel/
├── vercel.json              # Vercel config + cron definitions
├── package.json
├── .env.local               # Local env vars (not committed)
├── .env.production          # Production env vars (Vercel dashboard)
│
├── api/
│   ├── cron/
│   │   ├── email-ingest.js          # Email pipeline (5 min)
│   │   ├── qualified-notifier.js    # Slack notifier (30 min)
│   │   ├── interview-email-sender.js # Interview emails (5 min)
│   │   └── rejection-email-sender.js # Rejection emails (15 min)
│   │
│   ├── slack/
│   │   └── interaction.js           # Slack webhook receiver
│   │
│   └── health.js                    # Health check
│
├── lib/
│   ├── frappe.js            # Frappe API client
│   ├── slack.js             # Slack API client
│   ├── email.js             # IMAP + nodemailer
│   ├── ai-extract.js        # AI extraction (OpenAI/Groq)
│   └── resume-parser.js     # PDF/DOCX text extraction
│
└── tmp/                     # Temp file storage (Vercel /tmp)
```

### 2. vercel.json

```json
{
  "functions": {
    "api/cron/*.js": {
      "maxDuration": 60,
      "memory": 512
    }
  },
  "crons": [
    {
      "path": "/api/cron/email-ingest",
      "schedule": "*/5 * * * *"
    },
    {
      "path": "/api/cron/qualified-notifier",
      "schedule": "*/30 * * * *"
    },
    {
      "path": "/api/cron/interview-email-sender",
      "schedule": "*/5 * * * *"
    },
    {
      "path": "/api/cron/rejection-email-sender",
      "schedule": "*/15 * * * *"
    }
  ]
}
```

### 3. Environment Variables (Vercel Dashboard)

```
# Frappe HRMS
HRMS_API_KEY=75f3de7ab0af29f
HRMS_API_SECRET=4bac810ca494797
HRMS_BASE_URL=https://hrms.matlabinfotech.com

# Email (IMAP + SMTP)
EMAIL_HOST=imap.gmail.com
EMAIL_PORT=993
EMAIL_USER=hr@matlabinfotech.com
EMAIL_PASS=your-app-password
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=hr@matlabinfotech.com
SMTP_PASS=your-app-password

# Slack
SLACK_BOT_TOKEN=xoxb-...
SLACK_PIPELINE_CHANNEL=C0ASLSHT29W
SLACK_INTERVIEW_CHANNEL=C0B18S65QTH

# AI Extraction (pick one)
OPENAI_API_KEY=sk-...           # Option A: OpenAI
GROQ_API_KEY=gsk_...            # Option B: Groq (cheaper, faster)
# OR keep Ollama if you want local (not recommended for Vercel)

# Vercel
CRON_SECRET=your-cron-secret    # Protect cron endpoints
SLACK_SIGNING_SECRET=...        # For Slack webhook verification
```

### 4. Key Files

#### `lib/frappe.js` — Frappe API Client

```javascript
const BASE = process.env.HRMS_BASE_URL;
const AUTH = `token ${process.env.HRMS_API_KEY}:${process.env.HRMS_API_SECRET}`;

export async function getResource(doctype, name, fields = []) {
  const url = name
    ? `${BASE}/api/resource/${doctype}/${encodeURIComponent(name)}?fields=${JSON.stringify(fields)}`
    : `${BASE}/api/resource/${doctype}?fields=${JSON.stringify(fields)}`;
  
  const res = await fetch(url, {
    headers: { Authorization: AUTH, Accept: 'application/json' }
  });
  return res.json();
}

export async function createResource(doctype, data) {
  const res = await fetch(`${BASE}/api/resource/${doctype}`, {
    method: 'POST',
    headers: { Authorization: AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  return res.json();
}

export async function updateResource(doctype, name, data) {
  const res = await fetch(`${BASE}/api/resource/${doctype}/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { Authorization: AUTH, 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  return res.json();
}

export async function uploadFile(filePath, doctype, docname) {
  const form = new FormData();
  form.append('file', await fs.readFile(filePath), path.basename(filePath));
  form.append('doctype', doctype);
  form.append('docname', docname);
  form.append('is_private', '1');
  
  const res = await fetch(`${BASE}/api/method/upload_file`, {
    method: 'POST',
    headers: { Authorization: AUTH },
    body: form
  });
  return res.json();
}
```

#### `api/cron/email-ingest.js` — Main Email Pipeline

```javascript
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import pdf from 'pdf-parse';
import mammoth from 'mammoth';
import { createTransport } from 'nodemailer';
import { getResource, createResource, updateResource, uploadFile } from '../../lib/frappe.js';
import { extractCandidateInfo } from '../../lib/ai-extract.js';

const STATE_KEY = 'processed-emails';

export default async function handler(req, res) {
  // Verify cron secret
  if (req.headers['x-cron-secret'] !== process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // Load state from Vercel KV or a JSON file in /tmp
  const state = await loadState(STATE_KEY);
  
  // Connect to IMAP
  const client = new ImapFlow({
    host: process.env.EMAIL_HOST,
    port: parseInt(process.env.EMAIL_PORT),
    secure: true,
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
  });
  
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  
  try {
    // Fetch only UIDs > last processed
    const messages = [];
    for await (const msg of client.fetch(
      { uid: { gt: state.maxUid || 0 } },
      { uid: true, envelope: true, bodyParts: [''], source: true }
    )) {
      const parsed = await simpleParser(msg.source);
      const attachments = [];
      
      // Download & parse attachments
      for (const attach of parsed.attachments || []) {
        if (['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
            .includes(attach.contentType)) {
          const text = attach.contentType === 'application/pdf'
            ? await pdf(attach.content).then(d => d.text)
            : await mammoth.extractRawText({ buffer: attach.content }).then(r => r.value);
          
          attachments.push({ filename: attach.filename, text, buffer: attach.content });
        }
      }
      
      messages.push({
        uid: msg.uid,
        from: parsed.from?.text,
        fromEmail: parsed.from?.value?.[0]?.address,
        subject: parsed.subject,
        body: parsed.text || '',
        html: parsed.html || '',
        attachments,
        date: parsed.date
      });
    }
    
    // Process each new email
    for (const email of messages) {
      // 1. Check if applicant already exists
      const existing = await getResource('Job Applicant', null, ['name', 'email_id']);
      const exists = existing.data?.find(a => a.email_id === email.fromEmail);
      
      if (exists) {
        // Update existing applicant with reply fields
        const replyFields = await extractCandidateInfo(email.body, null);
        if (Object.keys(replyFields).length > 0) {
          await updateResource('Job Applicant', exists.name, replyFields);
        }
        continue;
      }
      
      // 2. Extract candidate info via AI
      const resumeText = email.attachments[0]?.text || null;
      const candidate = await extractCandidateInfo(email.body, resumeText);
      
      // 3. Match job opening
      const jobMatch = await matchJobOpening(candidate.job_title);
      
      // 4. Create applicant in Frappe
      const applicant = await createResource('Job Applicant', {
        applicant_name: candidate.name || email.from,
        email_id: email.fromEmail,
        phone_number: candidate.phone || '',
        job_title: jobMatch?.job_title || candidate.job_title || 'Open Application',
        job_opening: jobMatch?.job_opening || '',
        status: 'Open',
        source: 'Email',
        primary_skills: candidate.skills?.join(', ') || '',
        total_experience_years: candidate.experience_years,
        current_location: candidate.current_location,
        current_ctc: candidate.current_ctc,
        expected_ctc: candidate.expected_ctc,
        notice_period_days: candidate.notice_period_days,
        highest_qualification: candidate.highest_qualification,
        year_of_passout: candidate.year_of_passout,
        serving_notice_period: candidate.serving_notice_period,
        willing_relocate_surat: candidate.willing_relocate_surat,
        reason_for_job_change: candidate.reason_for_job_change,
        last_working_day: candidate.last_working_day,
        custom_availability_date: candidate.availability_date,
        custom_availability_time: candidate.availability_time,
        notes: `Applied via Email. Skills: ${candidate.skills?.join(', ') || 'N/A'}. Experience: ${candidate.experience_years || 'N/A'} years.`
      });
      
      // 5. Upload resume attachment
      if (email.attachments.length > 0 && applicant.data?.name) {
        await uploadFile(email.attachments[0].buffer, 'Job Applicant', applicant.data.name);
      }
      
      // 6. Send confirmation email
      await sendConfirmationEmail(email.fromEmail, candidate.name || email.from);
      
      // 7. Update state
      state.maxUid = Math.max(state.maxUid || 0, email.uid);
    }
    
    await saveState(STATE_KEY, state);
    
  } finally {
    lock.release();
    await client.logout();
  }
  
  res.json({ success: true, processed: messages.length });
}
```

#### `lib/ai-extract.js` — AI Extraction (OpenAI/Groq)

```javascript
export async function extractCandidateInfo(emailBody, resumeText) {
  const combined = [
    emailBody ? `--- EMAIL BODY ---\n${emailBody.substring(0, 3000)}` : '',
    resumeText ? `--- RESUME ---\n${resumeText.substring(0, 10000)}` : ''
  ].filter(Boolean).join('\n\n').substring(0, 5000);

  const prompt = `You are a precise resume parser. Extract structured candidate data from the text below. Return ONLY valid JSON.

Fields: name, email, phone, job_title, skills (array), experience_years (number), highest_qualification, year_of_passout, current_location, current_ctc, expected_ctc, notice_period_days, serving_notice_period, willing_relocate_surat, reason_for_job_change, last_working_day, availability_date, availability_time.

Rules:
- name: Extract from RESUME text only, not email sender
- email: From email body or resume
- job_title: The position they're APPLYING FOR (from email subject/body), NOT past job titles
- experience_years: Calculate from date ranges if not explicitly stated
- current_ctc/expected_ctc: Preserve EXACTLY as written (₹ symbol, commas, ranges)
- serving_notice_period: "Yes"/"No" only if explicitly stated
- willing_relocate_surat: "Yes"/"No" only if explicitly stated; null if already in Surat
- availability_date/availability_time: Extract interview availability aggressively
- Set null for missing fields. Do NOT fabricate.

${combined}`;

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
      max_tokens: 4096
    })
  });

  const data = await response.json();
  const text = data.choices?.[0]?.message?.content || '';
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  
  if (jsonMatch) {
    return JSON.parse(jsonMatch[0]);
  }
  
  return {};
}
```

#### `api/slack/interaction.js` — Slack Webhook (CASE 1-8)

```javascript
export default async function handler(req, res) {
  // Verify Slack signing secret
  // ... (standard Slack verification)
  
  const payload = JSON.parse(req.body.payload);
  const { channel, user, text, thread_ts } = payload;
  
  // Only process #hrms-pipeline and #hrms-interview
  if (!['C0ASLSHT29W', 'C0B18S65QTH'].includes(channel.id)) {
    return res.status(200).send(''); // Acknowledge but ignore
  }
  
  // Parse structured reply
  const parsed = parseStructuredReply(text);
  
  if (!parsed) {
    await postSlackReply(channel.id, thread_ts, 
      '❌ Invalid format. Use:\n```\nstatus: accept/reject\ncandidate_email: ...\n```');
    return res.status(200).send('');
  }
  
  // Look up applicant by email
  const applicant = await getResource('Job Applicant', null, ['name', 'status']);
  const match = applicant.data?.find(a => a.email_id === parsed.candidate_email);
  
  if (!match) {
    await postSlackReply(channel.id, thread_ts,
      `❌ No applicant found with email: ${parsed.candidate_email}`);
    return res.status(200).send('');
  }
  
  // Process based on case
  if (parsed.status === 'reject') {
    await updateResource('Job Applicant', match.name, {
      status: 'Rejected',
      custom_rejection_reason: parsed.rejection_reason
    });
    await postSlackReply(channel.id, thread_ts,
      `✅ ${match.name} → Rejected. Reason stored.`);
  }
  else if (parsed.status === 'accept') {
    await updateResource('Job Applicant', match.name, {
      status: 'Accepted',
      custom_interview_email_sent: 0
    });
    await postSlackReply(channel.id, thread_ts,
      `✅ ${match.name} → Accepted. Interview email will be sent.`);
  }
  // ... CASE 3-8 handlers
  
  return res.status(200).send('');
}
```

### 5. Vercel Cron Limitations & Workarounds

| Limitation | Workaround |
|-----------|------------|
| **Max 60s execution** | Split long tasks (email ingest) into batches. Use `maxDuration: 60` in vercel.json |
| **/tmp is ephemeral** | Use Vercel KV (Redis) for state like `processed-emails.json` |
| **No persistent IMAP connection** | Each cron run opens a new IMAP connection. Use UID tracking to avoid re-processing |
| **No background workers** | All processing must complete within the function timeout |
| **Free tier: 2 cron jobs** | Upgrade to Pro ($20/mo) for unlimited cron jobs |
| **No file system persistence** | Store state in Vercel KV or Supabase |

### 6. State Management (Vercel KV)

```javascript
// lib/state.js
import { kv } from '@vercel/kv';

export async function loadState(key) {
  const state = await kv.get(key);
  return state || { maxUid: 0, processedIds: [] };
}

export async function saveState(key, state) {
  await kv.set(key, state);
}
```

### 7. Deployment

```bash
# 1. Install Vercel CLI
npm i -g vercel

# 2. Deploy
cd hr-bot-vercel
vercel --prod

# 3. Set environment variables
vercel env add HRMS_API_KEY
vercel env add HRMS_API_SECRET
# ... etc

# 4. Verify cron jobs
vercel cron list
```

---

## What Changes & What Stays

**Stays the same:**
- Frappe HRMS (hrms.matlabinfotech.com) — no changes needed
- Slack channels (#hrms-pipeline, #hrms-interview)
- All Frappe custom fields (custom_cto_interviewer, custom_interview_mode, etc.)
- CASE 1-8 structured reply format
- Email credentials (IMAP/SMTP)

**Changes:**
- Local Mac cron → Vercel Cron Jobs
- Local Ollama AI → Groq/OpenAI API (faster, cheaper, no local dependency)
- Local file state → Vercel KV (Redis)
- Local Node.js scripts → Vercel Serverless Functions
- No more `email-processor.py` — everything in Node.js
- No more `hrms.js` wrapper — direct Frappe API calls via `fetch`

**What you lose:**
- Local file access (can't write to `incoming-resumes/`)
- Long-running processes (60s max on Vercel)
- Direct filesystem state (use KV instead)

---

## Cost Estimate

| Service | Cost |
|---------|------|
| Vercel Pro | $20/mo |
| Vercel KV (250MB) | $0 (included with Pro) |
| Groq API (llama-3.3-70b) | ~$0.50/mo (free tier available) |
| **Total** | **~$20.50/mo** |

---

## Alternative: Keep Local + Add Vercel for Slack

If you don't want to move everything, the **minimum Vercel migration** is just the Slack interaction handler:

```
Local Mac (unchanged):
  - email-processor.py
  - email-hrms-ingestor.mjs
  - qualified-slack-notifier.mjs
  - interview-email-sender.mjs
  - rejection-email-sender.mjs

Vercel (new):
  - /api/slack/interaction  ← Receives Slack webhooks
  - /api/health             ← Health check
```

This way, Slack structured replies (CASE 1-8) are handled by Vercel (always online), while the email pipeline still runs locally.