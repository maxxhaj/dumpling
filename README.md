# Dumpling 🥟 — dump it all, Pip remembers

A phone-first, local-first "commonplace" app. You dump anything (text, photos, voice notes,
WhatsApp/Instagram exports, links) into Chat; **Pip** (Gemini via the Antigravity CLI on your VM) files it into pages in your
Library, keeps Home current, and answers questions from everything you've ever dumped.

Plain HTML/JS PWA. No build step, no server, no database. Your data stays in your phone's browser storage.

## Setup (the short version)
1. **Deploy the app**: this repo is a static site + one Vercel function (`api/beacon.js`). No build step.
   `npx vercel deploy --prod` → you get `https://<name>.vercel.app`. Optional: add a Vercel Blob store to the project (lets the app find your VM again after reboots).
2. **Give Pip a brain**: on your Linux VM run
   `curl -fsSL https://<name>.vercel.app/brain.sh | APP=https://<name>.vercel.app bash`
   It installs the Antigravity CLI (`agy`), a tiny Python bridge (`bridge.py`), a Cloudflare quick tunnel, and systemd services. You sign in to agy once with your Google AI Pro account.
3. **Pair your phone**: scan the QR it prints (or paste the pair code in ☰ → Brain). Install to home screen.

`CLAUDE-VM-PROMPT.md` = a prompt that makes Claude Code on the VM do all of the above for you.

## Importing
- **WhatsApp**: chat → ⋮ → More → Export chat → *Without media* → share to Dumpling (or save the file and import it). Android and iOS formats are both parsed.
- **Instagram**: Accounts Center → Your information → Download your information → *Messages* (+ Saved) → format **JSON** → import the zip.
- Pick which chats go in. They're chunked and keyword-indexed for search. Tick **Let Pip read them** to pull people, birthdays, plans and money into your Library (one agy call per ~18k characters, so big chats take a while).

## How it works
```
Phone (PWA, IndexedDB)  ──HTTPS──►  cloudflared quick tunnel  ──►  bridge.py (VM)  ──►  agy -p  (your Google AI Pro)
   chat / photo / voice-to-text           ▲ URL changes on reboot → bridge posts it to /api/beacon, app re-finds it
   └─► saved as a raw "memory" item
   └─► prompt = library index + top-k memories (BM25) + recent chat
         returns { reply, ops[] }   ops: create_page, add_entry, update_entry, set_notes, habit_check…
   └─► ops applied to pages → Home / Library re-render
```
Page kinds: `log` (numbers over time → totals + daily bars), `people` (birthdays, groups),
`habits` (14-day dots), `tasks` (due dates → Home "Coming up"), `collection` (photos/links grid), `notes`.

Files: `app.js` UI · `brain.js` agy bridge client + memory search + ops · `bridge.py` VM side · `brain.sh` VM installer · `api/beacon.js` tunnel finder · `importers.js` WhatsApp/IG parsers · `db.js` IndexedDB · `sw.js` offline + share target.

## Things to know
- **Back up** (☰ → Backup). Clearing site data or uninstalling the browser deletes everything. Backups leave out your API key.
- The bridge only answers requests carrying your token (in the pair link's #fragment, never sent to Vercel). agy runs with `--sandbox` in an empty folder, with per-call `--settings` that deny shell, file writes and MCP and only allow reading the attached photos (whatever your global agy settings say).
- Optional: ☰ → Brain → Advanced lets you use a Gemini API key instead of agy (adds semantic search + audio).
- `dumpling-pair` on the VM re-prints the QR. Logs: `journalctl -u dumpling-brain -f`.
