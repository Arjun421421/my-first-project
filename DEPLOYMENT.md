# HallConnect deployment

The Netlify site serves the frontend. Render runs the Express API, and Neon PostgreSQL stores accounts, bookings, hall maintenance schedules, events, announcements, and per-student notifications/read status persistently. Booking and maintenance writes are serialized so simultaneous requests cannot claim overlapping hall times.

## 1. Create the Neon database

1. Create a project at [Neon](https://neon.tech/).
2. Copy its PostgreSQL connection string from the dashboard. Keep it private; it is the `DATABASE_URL` secret.

## 2. Deploy the API to Render

1. Push this project to a private or public GitHub repository.
2. In Render, choose **New → Blueprint** and connect the repository.
3. Render reads `render.yaml` and creates the `community-hall-booking-api` free web service.
4. When prompted, set `DATABASE_URL` to the Neon connection string, `ADMIN_EMAIL` to your admin email, and `ADMIN_PASSWORD` to a unique password of at least 12 characters. `FRONTEND_URL` defaults to the Netlify site and should be changed if the frontend is hosted elsewhere.
5. Wait for the service to become live. Check `https://community-hall-booking-api-oenc.onrender.com/api/health`; it should return `{"status":"ok"}`.

The Render service is the API only; the frontend is deployed separately on Netlify. Opening the API root URL returns a small service-status response and frontend link. It does not require the frontend `index.html` to be present in Render's backend root directory.

If Render assigns a different public service URL, update the API destination in both `netlify.toml` and `scripts/build-netlify.js` to that exact URL, then commit and push the change.

## 3. Redeploy the Netlify frontend

1. Connect the repository to the `warm-centaur-065fb3` Netlify site, if it is not connected already.
2. Set the base directory to the repository root. The included `netlify.toml` runs the safe static build and publishes only `dist`; the backend source and local data file are not included in the public site.
3. Trigger a new deploy after the Render service is live.
4. Test registration and login, hall availability checks, a booking, maintenance scheduling and removal, the admin decision, and both Excel downloads on `https://warm-centaur-065fb3.netlify.app`.

## Install HallConnect as an app

The Netlify site is installable as a Progressive Web App (PWA) on Android and supported browsers.

1. Deploy the site so `manifest.webmanifest`, `service-worker.js`, and the app icons are available.
2. Open `https://warm-centaur-065fb3.netlify.app` in Chrome on Android.
3. Use **Install App** when it appears, or open Chrome's menu and choose **Install app** / **Add to Home screen**.
4. Open HallConnect from the new home-screen icon. Booking and account features still need an internet connection.

The free Render service may sleep after inactivity, so the first request after a quiet period can take a little longer. Neon provides the persistent database; do not use Render's temporary filesystem for account or booking records.

## Local development

1. Copy `backend/.env.example` to `backend/.env` and set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to the credentials you want to use. Keep `backend/.env` private; it is excluded from Git.
2. Install backend dependencies with `cd backend` followed by `npm install`.
3. Start the API with `npm start`; it listens on port 5000 by default. Restart it after changing `backend/.env`.
4. Open the site at `http://localhost:5000/index.html`, or use VS Code Live Server. When served from `localhost` or `127.0.0.1` on another port, the frontend connects to the API on port 5000.
5. Students must create an account before signing in. For admin access, use the credentials set in `backend/.env`.
6. Run the backend regression suite with `npm test` from the `backend` directory.
