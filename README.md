# The Keepsake Smith

Storefront, customer portal and admin for a custom gifting brand. A buyer orders a keepsake; the recipient opens it with an access code and sees a 3D book with photographs, a private letter and audio.

## Stack

- Next.js 15 (App Router) and React 19, with three.js through react-three-fiber for the book
- Tailwind CSS 4
- PostgreSQL when `DATABASE_URL` is set; local JSON storage as a fallback for development
- Bunny.net storage and CDN for media, Brevo for transactional email
- Docker, nginx and GitHub Actions for delivery

## How it is delivered

```
push to main ─▶ GitHub Actions ─▶ image on ghcr.io ─▶ rolling update on Bunny Magic Containers
pull request ─▶ the same build, never published or deployed
```

- `Dockerfile`: multi-stage build (dependencies, build, runtime) on `node:22-alpine`, running Next.js in standalone mode.
- `docker-compose.yml`: the app behind an nginx reverse proxy for running on a single server.
- `nginx.conf`: proxies the app, serves the large texture and audio assets with their own routes, and rate-limits `/api` (10 requests a second per client, with a burst).
- `.github/workflows/deploy.yml`: builds on every pull request to prove it compiles, publishes only from `main` and manual runs, and fails the run if the rolling update fails. The third-party deploy action is pinned to a commit, not a moving branch. The comments in the file say why: a mistyped app id once made eight runs report success while the update step was failing.

## Security decisions

- Admin routes need `ADMIN_API_KEY`. There is no default: if it is unset in production, every admin route answers 503, so a missing secret fails closed.
- The admin lives on its own host. In production, `/admin` on the customer-facing host is blocked, and the apex domain redirects to the app host (`src/middleware.js`).
- Order records are sealed with AES-256-GCM before they are stored (`src/lib/order-crypto.js`). The media storage zone has a public pull zone in front of it, so without this anyone with an access code could read the order JSON, including email addresses and the private letter. With it, the CDN only ever serves ciphertext. The module accepts more than one key, so a key can be rotated.
- Secrets live in environment variables; `.env.example` lists them and nothing real is committed.

## Run it locally

```
cp .env.example .env     # fill ADMIN_API_KEY at least
npm ci
npm run dev              # http://localhost:3000
```

Without `DATABASE_URL`, orders are kept in `src/data/orders.json`.

## Deploy to your own server

```
SERVER_IP=203.0.113.10 ./deploy.sh
```

It prints the commands to run on the server: clone, then `docker-compose up --build -d`.
