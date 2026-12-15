#!/usr/bin/env bash
# Dumpling brain installer — run on your Linux box (e.g. the Oracle VM):
#   curl -fsSL https://dumpling-pip.vercel.app/brain.sh | bash
# Installs: Antigravity CLI (agy), cloudflared, a tiny Python bridge, two systemd services.
# Then prints a QR + pair code for your phone. Safe to re-run (keeps your token).
set -euo pipefail
APP="${APP:-https://dumpling-pip.vercel.app}"
D="$HOME/.dumpling"; mkdir -p "$D/work"; chmod 700 "$D"
export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"
say(){ printf "\n\033[1;36m🥟 %s\033[0m\n" "$*"; }
have(){ command -v "$1" >/dev/null 2>&1; }
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

say "Packages"
if have apt-get; then $SUDO apt-get update -qq >/dev/null 2>&1 || true; $SUDO apt-get install -y -qq python3 curl qrencode >/dev/null 2>&1 || true
elif have dnf; then $SUDO dnf install -y -q python3 curl qrencode >/dev/null 2>&1 || true
elif have yum; then $SUDO yum install -y -q python3 curl qrencode >/dev/null 2>&1 || true; fi
have python3 || { echo "python3 is required"; exit 1; }

if ! have agy; then say "Installing Antigravity CLI"; curl -fsSL https://antigravity.google/cli/install.sh | bash; export PATH="$HOME/.local/bin:$PATH"; fi
AGY="$(command -v agy)"; echo "agy: $AGY ($($AGY --version 2>/dev/null | head -1 || true))"

CF="$(command -v cloudflared || true)"
if [ -z "$CF" ]; then
  case "$(uname -m)" in x86_64|amd64) A=amd64;; aarch64|arm64) A=arm64;; armv7l) A=arm;; *) A=amd64;; esac
  say "Downloading cloudflared ($A)"
  curl -fsSL -o "$D/cloudflared" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$A"
  chmod +x "$D/cloudflared"; CF="$D/cloudflared"
fi

authed(){ out=$(cd "$D/work" && timeout 150 "$AGY" -p "Reply with exactly: ok" --output-format json </dev/null 2>&1) ; rc=$?; ! { [ $rc -ne 0 ] && echo "$out" | grep -qi "auth"; }; }
say "Checking your Antigravity sign-in"
if ! authed; then
  echo "You need to sign in to agy once with your Google AI Pro account."
  echo "It will print a link — open it on any device, approve, paste the code back if asked."
  echo "When you see the agy prompt, type /quit and press Enter."
  read -r -p "Press Enter to start sign-in… " _ </dev/tty
  (cd "$D/work" && "$AGY" </dev/tty >/dev/tty 2>&1) || true
  authed || { echo "Still not signed in. Run 'agy' yourself, sign in, then re-run this script."; exit 1; }
fi
echo "Signed in ✓"

say "Writing bridge"
curl -fsSL "$APP/bridge.py" -o "$D/bridge.py"
python3 - "$D/config.json" "$APP" <<'PY'
import json, os, secrets, sys
p, app = sys.argv[1], sys.argv[2]
c = json.load(open(p)) if os.path.exists(p) else {}
c.setdefault("token", secrets.token_urlsafe(32)); c.setdefault("beacon_id", secrets.token_urlsafe(12))
c.setdefault("beacon_secret", secrets.token_urlsafe(32)); c.setdefault("port", 8787); c.setdefault("effort", "low"); c.setdefault("parallel", 2)
c["app"] = app
json.dump(c, open(p, "w"), indent=1); os.chmod(p, 0o600)
PY

PY="$(command -v python3)"
if have systemctl && [ -d /run/systemd/system ]; then
  say "Installing services"
  $SUDO tee /etc/systemd/system/dumpling-brain.service >/dev/null <<EOF
[Unit]
Description=Dumpling brain (agy bridge)
After=network-online.target
[Service]
User=$USER
Environment=HOME=$HOME
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$PY $D/bridge.py
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF
  $SUDO tee /etc/systemd/system/dumpling-tunnel.service >/dev/null <<EOF
[Unit]
Description=Dumpling tunnel (cloudflared quick tunnel)
After=network-online.target
[Service]
User=$USER
ExecStart=$CF tunnel --no-autoupdate --metrics 127.0.0.1:47811 --url http://127.0.0.1:8787
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
EOF
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable --now dumpling-brain dumpling-tunnel >/dev/null 2>&1
  $SUDO systemctl restart dumpling-brain dumpling-tunnel
else
  say "No systemd — starting in background (won't survive reboot)"
  pkill -f "$D/bridge.py" 2>/dev/null || true; pkill -f "metrics 127.0.0.1:47811" 2>/dev/null || true
  nohup "$PY" "$D/bridge.py" >"$D/brain.log" 2>&1 &
  nohup "$CF" tunnel --no-autoupdate --metrics 127.0.0.1:47811 --url http://127.0.0.1:8787 >"$D/tunnel.log" 2>&1 &
fi

say "Waiting for the tunnel"
URL=""
for _ in $(seq 1 60); do
  URL=$(curl -fs http://127.0.0.1:47811/quicktunnel 2>/dev/null | python3 -c 'import sys,json;h=json.load(sys.stdin).get("hostname");print("https://"+h if h else "")' 2>/dev/null || true)
  [ -n "$URL" ] && break; sleep 2
done
[ -n "$URL" ] || { echo "Tunnel didn't come up. Check: journalctl -u dumpling-tunnel -n 50"; exit 1; }

cat > "$HOME/.local/bin/dumpling-pair" <<EOF
#!/usr/bin/env bash
URL=\$(curl -fs http://127.0.0.1:47811/quicktunnel | python3 -c 'import sys,json;print("https://"+json.load(sys.stdin)["hostname"])')
CODE=\$(python3 -c 'import json,base64,sys;c=json.load(open("$D/config.json"));print(base64.urlsafe_b64encode(json.dumps({"u":sys.argv[1],"t":c["token"],"b":c["beacon_id"]}).encode()).decode().rstrip("="))' "\$URL")
LINK="$APP/#pair=\$CODE"
command -v qrencode >/dev/null && qrencode -t ANSIUTF8 -m 1 "\$LINK"
printf "\nScan the QR with your phone, or open:\n  %s\n\nPair code (iPhone: paste it in Dumpling → Brain):\n  %s\n\n" "\$LINK" "\$CODE"
EOF
chmod +x "$HOME/.local/bin/dumpling-pair"

say "Done. Pip's brain is live 🧠"
"$HOME/.local/bin/dumpling-pair"
echo "Re-show this any time: dumpling-pair   ·   logs: journalctl -u dumpling-brain -f"
