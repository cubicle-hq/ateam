// The base image already boots Xfce through LightDM. Only the viewer transport
// belongs in the runtime image. Credentials and processes belong to the live Box.
export const prepareDesktopViewer = `set -eu
if ! command -v x11vnc >/dev/null || ! command -v websockify >/dev/null || ! test -r /usr/share/novnc/vnc.html; then
  sudo -n apt-get -o DPkg::Lock::Timeout=120 update -qq
  sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y --no-install-recommends x11vnc websockify novnc
fi`;

export const openDesktopViewer = `set -eu
sudo -n bash -s <<'VIEWER'
set -eu
umask 077
dir=/run/ateam-desktop
install -d -m 700 "$dir"
exec 9>"$dir/lock"
flock 9
test -r /run/lightdm/root/:0 || { echo "The Debian desktop display is not ready."; exit 1; }
if ! test -s "$dir/password"; then openssl rand -base64 6 > "$dir/password"; fi
if ! systemctl is-active --quiet ateam-desktop-display; then
  systemd-run --quiet --collect --unit=ateam-desktop-display /usr/bin/x11vnc -display :0 -auth /run/lightdm/root/:0 -localhost -no6 -rfbport 15901 -passwdfile "$dir/password" -forever -shared
fi
if ! systemctl is-active --quiet ateam-desktop-viewer; then
  systemd-run --quiet --collect --unit=ateam-desktop-viewer --uid=nobody /usr/bin/websockify --web=/usr/share/novnc 127.0.0.1:16081 127.0.0.1:15901
fi
for i in {1..50}; do
  if ss -H -ltn 'sport = :15901' | grep -q . && curl -fsS -o /dev/null http://127.0.0.1:16081/vnc.html 2>/dev/null; then
    cat "$dir/password"
    exit 0
  fi
  sleep .1
done
echo "Could not connect to the Debian desktop."
exit 1
VIEWER`;
