# TaskFlow Pro

A full-stack productivity dashboard built with semantic HTML, modern CSS, vanilla JavaScript and Node.js/Express. It combines task management, a Pomodoro focus timer and productivity reports.

## Features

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
| GET | `/api/tasks` | List tasks |
| POST | `/api/tasks` | Create a task |
| PATCH | `/api/tasks/:id` | Update selected task fields |
| DELETE | `/api/tasks/:id` | Delete a task |
| GET | `/api/sessions` | List focus sessions |
| POST | `/api/sessions` | Save a completed focus session |

## Data storage

The server creates `data/tasks.json` and `data/sessions.json` automatically. This file-based storage is suitable for a local portfolio demo, not concurrent multi-user production deployment. For a deployed multi-user app, add authentication and migrate persistence to MongoDB or PostgreSQL.

## Notes

- The timer runs in the browser. Keep the tab open for the most reliable experience; the countdown itself compensates for background-tab timer throttling.
- A focus session is recorded only after the full focus interval completes. Paused or reset sessions are not counted.
- Reports are calculated from saved focus sessions and the current task collection.
