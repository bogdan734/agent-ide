#!/bin/sh
set -eu
: "${AUTHORIZED_KEY:?AUTHORIZED_KEY must hold the public key to accept}"
for user in cockpit zshuser dashuser fishuser; do
  install -d -m 700 -o "$user" -g "$user" "/home/$user/.ssh"
  printf '%s\n' "$AUTHORIZED_KEY" > "/home/$user/.ssh/authorized_keys"
  chown "$user:$user" "/home/$user/.ssh/authorized_keys"
  chmod 600 "/home/$user/.ssh/authorized_keys"
done
exec /usr/sbin/sshd -D -e
