# Connecting sua.saphron.org to the Render deployment

Goal: `https://sua.saphron.org` shows the landing site, and `https://sua.saphron.org/app`
is the app. The app stays hosted on Render; the subdomain just points at it.

Why this approach: Squarespace (which hosts saphron.org) can't run a Node/Express
server or reverse-proxy an external app under a path. The clean, standard method is a
**subdomain CNAME → Render custom domain**, which also gets a free auto-renewing TLS cert.
One Render service already serves both landing (`/`) and app (`/app`), so a single
subdomain covers both.

---

## Step 1 — Add the custom domain in Render
1. Render dashboard → your `saphron-sua` web service → **Settings** → **Custom Domains**.
2. Click **Add Custom Domain**, enter `sua.saphron.org`, confirm.
3. Render shows a **verification/DNS instruction**. For a subdomain it will be a **CNAME**
   whose target is your service host, i.e. `saphron-sua.onrender.com`
   (copy the exact value Render displays — don't guess it).
4. Leave this page open; you'll come back after DNS is set to see it go **Verified** and
   the certificate issue.

## Step 2 — Find where saphron.org's DNS is managed
The CNAME must be added wherever the domain's DNS records live. Two common cases:
- **Squarespace-managed DNS** (domain bought through Squarespace, or Google Domains
  migrated into Squarespace): manage it in Squarespace → **Settings → Domains →
  saphron.org → DNS / DNS Settings**.
- **External registrar** (GoDaddy, Namecheap, Cloudflare, etc.): add the record in that
  provider's DNS panel instead.

How to check quickly: run `dig NS saphron.org +short` (or use https://dnschecker.org,
type `saphron.org`, record type **NS**). The nameservers tell you who controls DNS
(e.g. `*.squarespace.com`, `*.googledomains.com`, `*.cloudflare.com`).

## Step 3 — Add the CNAME record
In whichever DNS panel from Step 2, add:
- **Type:** CNAME
- **Host / Name:** `sua`   (just the subdomain label, not the full domain)
- **Value / Target / Data:** `saphron-sua.onrender.com`  (the exact target Render gave you)
- **TTL:** default (e.g. 1 hour / 3600)

Notes:
- Do NOT put `https://` or a trailing slash in the value — hostname only.
- Make sure there isn't already a conflicting `sua` A or CNAME record; remove/replace it.
- On **Squarespace DNS**: use the "Custom Records" section, Host `sua`, Type `CNAME`,
  Data `saphron-sua.onrender.com`.
- If DNS is on **Cloudflare**: set the record to **DNS only** (grey cloud) first so Render
  can validate and issue the cert. You can enable proxying (orange cloud) later, but if
  you do, set SSL mode to **Full (strict)** to avoid redirect loops.

## Step 4 — Wait for DNS to propagate, then verify in Render
- Propagation is usually minutes but can take up to ~24–48h.
- Back on the Render Custom Domains page, the domain flips to **Verified** and Render
  issues a Let's Encrypt certificate automatically.
- Test: open `https://sua.saphron.org` — landing loads with a valid padlock; then
  `https://sua.saphron.org/app` — the app login loads.

## Step 5 — Update app config for the new domain
1. **Firebase** (required for Google/Microsoft sign-in to work on the new host):
   Firebase Console → Authentication → **Settings → Authorized domains** → **Add domain** →
   `sua.saphron.org`.
2. **Render env var** `CLIENT_ORIGIN`: set to `https://sua.saphron.org`
   (or leave `*` if you prefer to accept any origin). Redeploy if you change it.
3. Nothing in the code needs to change: the landing's "Sign in" uses a relative `/app`
   link, and the app uses a relative base, so both work on any domain automatically.

## Optional — keep the www/root site on Squarespace
This only affects the `sua` subdomain. `saphron.org` and `www.saphron.org` keep pointing
at Squarespace exactly as they do now. You're only adding one new subdomain record.

## Quick reference
| Setting | Value |
|---|---|
| Custom domain (Render) | `sua.saphron.org` |
| DNS record type | CNAME |
| Host | `sua` |
| Target | `saphron-sua.onrender.com` (use exact value from Render) |
| TLS | Auto (Render / Let's Encrypt) |
| Firebase authorized domain to add | `sua.saphron.org` |
