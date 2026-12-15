# Prompt for Claude Code on the VM

Copy everything below the line into Claude Code running on the Oracle VM (start it in your home folder).
Before that, put the repo zip on the VM, e.g. from your laptop: `scp Dumpling-repo.zip ubuntu@<vm-ip>:~/`

---

You're setting up **Dumpling**, my personal "dump everything" PWA, end to end on this Linux VM. The full source is in `~/Dumpling-repo.zip` (a git repo with history). Do every step yourself. Only stop for things that truly need me: browser sign-ins (GitHub, Vercel, Google/agy). When you need me, say exactly what to do in one line. Keep going after I confirm.

**What it is:** a static PWA (`index.html`, `app.js`, `brain.js`, `db.js`, `importers.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, icons) plus one Vercel function, `api/beacon.js`. The function uses `@vercel/blob` and stores only the VM's current tunnel URL. There is no build step. The AI "brain" runs here on the VM: `bridge.py` (Python stdlib, 127.0.0.1:8787) calls `agy -p` (Antigravity CLI, signed in with my Google AI Pro). A cloudflared quick tunnel exposes it, and `brain.sh` installs all of that. Read `README.md`, `brain.sh` and `bridge.py` first.

## Steps

1. **Unpack.** Unzip to `~/dumpling` (it contains `.git`). Make sure `git`, `gh`, `node` ≥ 20 with `npx`, `python3`, `curl` and `unzip` are installed. Install missing ones with apt/dnf via sudo. For Node, use NodeSource 22.x or the distro package.

2. **GitHub repo (private).**
   - Run `gh auth status`. If it isn't logged in, run `gh auth login --web --git-protocol https`, show me the device code and URL, and wait.
   - In `~/dumpling`: `gh repo create dumpling --private --source=. --remote=origin --push`. If the name is taken, use `dumpling-app`.
   - Print the repo URL.

3. **Deploy to Vercel** (production, project name `dumpling-pip`).
   - Run `npx vercel@latest whoami`. If not logged in, run `npx vercel@latest login`, give me the link or code, and wait.
   - `cd ~/dumpling && npx vercel@latest link --yes --project dumpling-pip`. If `dumpling-pip` doesn't exist yet, create it in my personal scope with framework "Other", no build command, and root `.` as output.
   - Connect the GitHub repo so pushes auto-deploy: `npx vercel@latest git connect`. If that fails, skip it and tell me.
   - Blob store for the beacon: try `npx vercel@latest blob store add dumpling-beacon` (or whatever the current CLI offers), and make sure it's connected to `dumpling-pip` so `BLOB_READ_WRITE_TOKEN` exists in production (`npx vercel@latest env ls`). If the CLI can't do it, tell me the exact dashboard clicks (Storage → Create → Blob → connect to dumpling-pip), wait, then continue.
   - `npx vercel@latest deploy --prod --yes`. Record the production URL as `APP` (the stable `*.vercel.app` alias, not the per-deployment URL).
   - Make sure Deployment Protection doesn't block the production URL. It must open without a Vercel login. Check with curl.
   - **Verify** with curl: `$APP/` returns 200 HTML, `$APP/brain.sh` and `$APP/bridge.py` return 200 text, and `$APP/api/beacon?id=testtesttest` returns a JSON 404 `{"error":"unknown"}`, not a 500. If the function returns 500, check the logs (`npx vercel@latest logs`) and fix it, usually the missing Blob token. Then redeploy.

4. **Brain on this VM.**
   - Check agy: `export PATH="$HOME/.local/bin:$PATH"; agy --version`. If it's missing, run `curl -fsSL https://antigravity.google/cli/install.sh | bash`.
   - Check the sign-in: `cd /tmp && timeout 120 agy -p "Reply with exactly: ok" --output-format json`. If it says auth is required, I must sign in interactively (your shell isn't a TTY). Tell me to type `! agy` here, or run `agy` in another SSH session, choose Google OAuth, open the printed link, approve, then `/quit`. Wait, then re-check.
   - Run the installer: `curl -fsSL "$APP/brain.sh" | APP="$APP" bash`. It needs sudo for apt and systemd, and passwordless sudo is normal on Oracle images. Its sign-in step will pass because agy is already signed in. If it fails, read the error, fix it, and re-run (it's idempotent).
   - Confirm `systemctl status dumpling-brain dumpling-tunnel` shows both active, and `journalctl -u dumpling-brain -n 30` shows a `tunnel -> https://….trycloudflare.com` line. That line means the beacon POST worked.

5. **Smoke test the brain** (don't print the token anywhere except in step 6):
   ```bash
   TOKEN=$(python3 -c 'import json,os;print(json.load(open(os.path.expanduser("~/.dumpling/config.json")))["token"])')
   curl -s -H "authorization: Bearer $TOKEN" localhost:8787/health
   time curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
     -d '{"system":"Reply as JSON {\"reply\":string,\"ops\":[]}","prompt":"say hi in 3 words"}' localhost:8787/v1/generate
   ```
   - Also test a photo: send `icon-192.png` base64 as `images:[{"mime":"image/png","data":"…"}]` with the prompt "what is in the photo?". If agy can't see it (soft-denied file read in headless mode), find the right `permissions.allow` rule for reading files in `~/.dumpling/work/**` and add it to `~/.gemini/antigravity-cli/settings.json`. Only allow file reads in that folder. Never `--dangerously-skip-permissions` and never shell commands. Then retest.
   - Test through the tunnel too: `curl -s -H "authorization: Bearer $TOKEN" "$(cat ~/.dumpling/tunnel_url)/health"`.
   - Report the latency. If replies are slow, try `agy models`, then set a fast Flash model and `"effort":"low"` in `~/.dumpling/config.json` (`"model": "<slug>"`), restart `dumpling-brain`, and re-time it. Keep whichever is fastest while still giving sensible JSON.

6. **Pair my phone.** Run `dumpling-pair` and show me its QR, link and pair code exactly as printed. Tell me: on Android, scan it in Chrome, then ⋮ → Install app. On iPhone, open `$APP` in Safari, tap Share → Add to Home Screen, open it, then ☰ → Brain and paste the pair code.

7. **Wrap up.** Commit any fixes you made in `~/dumpling` (never commit `~/.dumpling/config.json`, tokens or `.vercel/`), push, and let it auto-deploy. Then give me a 5-line summary: app URL, repo URL, the brain's status and latency, anything still manual, and the commands I'll need later (`dumpling-pair`, `journalctl -u dumpling-brain -f`, `sudo systemctl restart dumpling-brain dumpling-tunnel`).

**Rules:** the repo stays private. Secrets stay in `~/.dumpling/config.json` (chmod 600) and Vercel env vars only. Don't expose port 8787 publicly; only the tunnel reaches it. Don't change the app's look. If something in the code is broken, fix it properly, explain the fix in one line, and commit it.
