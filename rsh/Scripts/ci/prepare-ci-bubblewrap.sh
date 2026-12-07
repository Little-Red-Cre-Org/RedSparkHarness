#!/usr/bin/env bash
set -euo pipefail

# Ubuntu's package transaction scans the hosted image's full dpkg database and
# runs post-install hooks. CI needs only the signed-archive payload, so pin and
# verify that payload before extracting it into the ephemeral runner directory.
readonly BUBBLEWRAP_VERSION='0.9.0-1ubuntu0.3'
readonly BUBBLEWRAP_SHA256='2461f1beee9cb04c8942739fe1a2b37e7b7c2a3d518f0779dc75f9245baa3094'
readonly BUBBLEWRAP_BINARY_SHA256='e318903862396f96de3df57264e0158682b952fd3fb53ac23d876413e7b30f71'
readonly GIT_SANDBOX_RUNNER_DIR='/usr/local/libexec/redspark-ci'
readonly BUBBLEWRAP_URL="https://archive.ubuntu.com/ubuntu/pool/main/b/bubblewrap/bubblewrap_${BUBBLEWRAP_VERSION}_amd64.deb"

: "${RUNNER_TEMP:?prepare-ci-bubblewrap requires RUNNER_TEMP}"
: "${GITHUB_PATH:?prepare-ci-bubblewrap requires GITHUB_PATH}"
: "${GITHUB_ENV:?prepare-ci-bubblewrap requires GITHUB_ENV}"

if [[ "$(uname -s)" != 'Linux' || "$(uname -m)" != 'x86_64' ]]; then
  echo 'prepare-ci-bubblewrap supports only Linux x86_64 hosted runners' >&2
  exit 1
fi

archive="${RUNNER_TEMP}/bubblewrap_${BUBBLEWRAP_VERSION}_amd64.deb"
root="${RUNNER_TEMP}/dsh-bubblewrap"

curl --fail --silent --show-error --location --retry 3 --retry-all-errors --output "$archive" "$BUBBLEWRAP_URL"
printf '%s  %s\n' "$BUBBLEWRAP_SHA256" "$archive" | sha256sum --check --status
mkdir -p "$root"
dpkg-deb --extract "$archive" "$root"

# The Git sandbox accepts a fixed root-owned runner. Verify the staged bytes
# again after crossing into the protected directory, then publish atomically.
sudo bash -euo pipefail -c "$(cat <<'INSTALL_GIT_SANDBOX_RUNNER'
destination=$1
digest=$2
for directory in / /usr /usr/local /usr/local/libexec "$destination"; do
  if [[ -L "$directory" ]]; then
    printf 'Git sandbox runner directory is a symlink: %s\n' "$directory" >&2
    exit 1
  fi
  if [[ ! -e "$directory" ]]; then
    install -d -m 0755 -- "$directory"
  fi
  read -r owner mode < <(stat -c '%u %a' -- "$directory")
  if [[ ! -d "$directory" || "$owner" != 0 ]] || (( (8#$mode & 8#022) != 0 )); then
    printf 'Git sandbox runner directory is not root-controlled: %s\n' "$directory" >&2
    exit 1
  fi
done

staged=$(mktemp -- "$destination/.bwrap.XXXXXXXX")
trap 'if [[ -e "$staged" ]]; then unlink -- "$staged"; fi' EXIT
cat > "$staged"
printf '%s  %s\n' "$digest" "$staged" | sha256sum --check --status
chmod 0755 "$staged"
mv -fT -- "$staged" "$destination/bwrap"
INSTALL_GIT_SANDBOX_RUNNER
)" rsh-install-git-bwrap "$GIT_SANDBOX_RUNNER_DIR" "$BUBBLEWRAP_BINARY_SHA256" < "$root/usr/bin/bwrap"

sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 \
  || echo 'apparmor userns knob absent — the functional probe decides'
"$root/usr/bin/bwrap" --version
"$root/usr/bin/bwrap" --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- true
echo 'bubblewrap functional probe passed'

# Verify the fixed runner can create the namespaces and bind an open directory.
# CI Host tests and Web replay then exercise the production seccomp and RPC path.
"$GIT_SANDBOX_RUNNER_DIR/bwrap" \
  --unshare-user --unshare-pid --unshare-net --unshare-ipc --unshare-uts \
  --disable-userns --cap-drop ALL --die-with-parent --new-session \
  --ro-bind / / --dev /dev --ro-bind-fd 3 "$root" -- /usr/bin/true 3< "$root"
printf '%s\n' "$root/usr/bin" >> "$GITHUB_PATH"
printf '%s\n' 'RSH_CI_GIT_BWRAP=1' >> "$GITHUB_ENV"
echo 'Git sandbox Bubblewrap functional probe passed'
