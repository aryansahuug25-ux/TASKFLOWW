# TaskFlow Pro

A full-stack productivity dashboard built with semantic HTML, modern CSS, vanilla JavaScript and Node.js/Express. It combines task management, a Pomodoro focus timer and productivity reports.

## Features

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
- Node.js 18 or newer
- npm

## Run locally

```bash
npm install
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
| GET | `/api/tasks` | List tasks |
| POST | `/api/tasks` | Create a task |
| PATCH | `/api/tasks/:id` | Update selected task fields |
| DELETE | `/api/tasks/:id` | Delete a task |
| GET | `/api/sessions` | List focus sessions |
| POST | `/api/sessions` | Save a completed focus session |

## Data storage

Run npm test for local regression checks. Use a session cookie on task and session routes and send JSON for mutations.

Local development uses private files under data/ with one server process. Keep this directory out of source control and backups accessible only to the operator. Existing shared tasks.json and sessions.json or their Redis equivalents remain untouched and are never assigned automatically. Back up that data before upgrading.

For deployment use HTTPS, NODE_ENV=production and persistent Upstash storage (UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN). Sessions expire after seven days, with up to ten active sessions per account. Sign-out revokes the current session. The built-in sign-in and registration limiter runs per process. Configure shared rate limiting at the hosting edge before scaling across instances. Test Redis with a staging database before release.

## Notes

- The timer runs in the browser. Keep the tab open for the most reliable experience; the countdown itself compensates for background-tab timer throttling.
- A focus session is recorded only after the full focus interval completes. Paused or reset sessions are not counted.
- Reports are calculated from saved focus sessions and the current task collection.
