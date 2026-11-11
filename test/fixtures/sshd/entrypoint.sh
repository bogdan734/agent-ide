#!/bin/sh
set -eu
: "${AUTHORIZED_KEY:?AUTHORIZED_KEY must hold the public key to accept}"
install -d -m 700 -o cockpit -g cockpit /home/cockpit/.ssh
printf '%s\n' "$AUTHORIZED_KEY" > /home/cockpit/.ssh/authorized_keys
chown cockpit:cockpit /home/cockpit/.ssh/authorized_keys
chmod 600 /home/cockpit/.ssh/authorized_keys
exec /usr/sbin/sshd -D -e
