# TaskFlow Pro

A full-stack productivity dashboard built with semantic HTML, modern CSS, vanilla JavaScript and Node.js/Express. It combines task management, a Pomodoro focus timer and productivity reports.

[Open TaskFlow](https://taskfloww-tau.vercel.app/)

## Features

### Ask Flow
- Use **Plan my day** for coaching, **Break it down** for editable steps, or **Snap & Dump** to drop/paste a whiteboard photo, sticky note, screenshot, or messy brain dump and extract tasks with suggested priorities and due dates. Only checked steps are saved, after you review them.
- Click **Speak plan** on any Ask Flow result to hear an expressive audio briefing generated with **Gemini 3.8 Flash-Lite TTS (`gemini-3.8-flash-lite-tts`)** (with browser speech fallback when `GEMINI_API_KEY` is unset).
- When `GEMINI_API_KEY` is configured on the server, signed-in requests use **Gemini (`gemini-helium`)** via the `@google/genai` Interactions API with structured JSON output (`store: false`). In **Plan my day** (`coach`) mode, a compact workspace summary (focus minutes vs goal, open/overdue counts, and up to five top tasks) is included so coaching reflects your real priorities.
- Without `GEMINI_API_KEY` (or if a Gemini request fails), the server falls back automatically to [MinishLab Potion 8M](https://huggingface.co/minishlab/potion-base-8M). Guest mode and the on-device switch use the local classifier directly.
- Try **Plan my next 45 minutes** after adding two tasks. The coach uses 25 minutes for the first, a five-minute break, then 15 minutes for the second.

### Cross-device sync
- Signed-in workspaces refresh every 20 seconds in visible tabs, on focus and reconnection, or when you click the sync indicator. A failed refresh leaves the last loaded view intact. Changes require a connection.
- Tasks and completed focus sessions sync. Running timers, preferences and guest data stay on one device. Conflicting edits trigger a refresh so you can reopen the newest version.

### Accounts
- Create an account with an email and a password of 12 to 256 characters, or continue as a guest.
- Each account has its own tasks, focus sessions and reports. Sign out using the top bar.
- Guest data remains in the browser profile, including previous offline data. Avoid guest mode on shared devices.
- Sign in with Google or link a matching Google identity from Account after signing in with a password.
- Forgot password sends a Firebase email sign-in link. Enter your account email and new password after opening the link. You can also generate a single-use backup code from Account.
- Successful resets revoke active TaskFlow sessions and the previous backup code.
- Firebase public web configuration lives in public/firebase.json. For another deployment, configure Google and email-link authentication, authorize the new hostname and update the recovery URL in accounts.js. No private service-account key is required.

### Tasks
- Create, edit, complete and delete tasks
- Due dates, priority levels and task statuses
- Search, filter and sort
- Overdue indicators and task summaries

### Focus timer
- 25-minute focus, 5-minute short break and 15-minute long break
- Start, pause, resume and reset controls
- Task association for focus sessions
- Focus sessions saved to the API when a focus interval completes
- Timer uses an absolute end timestamp so it stays accurate if the browser throttles background tabs

### Reports
- Total focus time and completed sessions
- Seven-day focus activity chart
- Task status distribution
- Recent focus session history

### Engineering
- Express REST API with server-side validation
- JSON file persistence for local development
- Atomic file replacement when saving data
- Accessible labels, status messages and responsive layouts
- No frontend framework or chart dependency

## Requirements
- Node.js 22 or newer
- npm

## Run locally

```bash
npm ci
npm start
```

Open [http://localhost:3000](http://localhost:3000).

For development with automatic server restarts:

```bash
npm run dev
```

Do not open `public/index.html` directly or use Live Server. The frontend calls the Express API, so start the Node server first.

## API

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/health` | Server health check |
| POST | /api/register | Create account and sign in |
| POST | /api/login | Sign in with email and password |
| GET | /api/me | Current account or null |
| POST | /api/logout | Revoke current session |
| GET | `/api/workspace` | Account tasks, completed focus sessions and storage backend |
| POST | `/api/tasks/batch` | Save one to six validated tasks atomically |
| POST | `/api/assistant` | Request a plan with mode and prompt |
| GET | `/api/tasks` | List tasks |
| POST | `/api/tasks` | Create a task |
| PATCH | `/api/tasks/:id` | Update selected task fields |
| DELETE | `/api/tasks/:id` | Delete a task |
| GET | `/api/sessions` | List focus sessions |
| POST | `/api/sessions` | Save a completed focus session |

For edits and deletes, send the task's quoted `updatedAt` value as `If-Match`. A 412 response means another device has changed the task. Load the workspace again before retrying. Server routes enforce account scoping, JSON body limits, field validation and request throttling.

## Automated checks

Run `npm run check` and `npm test`. Tests use temporary files, a Redis simulation and the bundled language model. Set `TEST_MONGODB_URI=mongodb://127.0.0.1:27017` only with a disposable local MongoDB instance to include migration and parallel writes. The test suite writes to the taskflow database. GitHub Actions runs the checks with a disposable MongoDB 8 service on pushes and pull requests.

## Data storage

Set `MONGODB_URI` for the signed-in workspace store. The first read copies each account's existing tasks and sessions from the previous store into separate versioned documents in `taskflow.workspaces`. Concurrent writes retry when the version changes. Credentials and login sessions stay in the original store. When configured, a MongoDB error fails the request to prevent divergent writes. Original copies remain as migration snapshots. Export newer records from MongoDB before reverting storage.

The compressed language model ships in `models/potion.bin` under the MIT license in `models/LICENSE.txt`. No provider key, paid inference, or runtime model download is needed. To reproduce the file, run `node models/build.js`. The script downloads a pinned revision, verifies the weight checksum and converts each vector to signed 8-bit values with its own scale.

Use a session cookie on task and session routes and send JSON for mutations.

Local development uses private files under data/ with one server process. Keep this directory out of source control and backups accessible only to the operator. Existing shared tasks.json and sessions.json or their Redis equivalents remain untouched and are never assigned automatically. Back up that data before upgrading.

For deployment use HTTPS, NODE_ENV=production and persistent Upstash storage (UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN). Sessions expire after seven days, with up to ten active sessions per account. Sign-out revokes the current session. The built-in sign-in and registration limiter runs per process. Configure shared rate limiting at the hosting edge before scaling across instances. Test Redis with a staging database before release.

## Notes

- The timer runs in the browser. Keep the tab open for the most reliable experience. The countdown itself compensates for background-tab timer throttling.
- A focus session is recorded only after the full focus interval completes. Paused or reset sessions are not counted.
- Reports are calculated from saved focus sessions and the current task collection.
