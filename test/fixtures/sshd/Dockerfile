# A throwaway sshd for the end-to-end tests: Debian, bash as login shell, a noisy .bashrc, git and node.
# Public-key login only; the key arrives at run time in AUTHORIZED_KEY.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server git procps ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd \
 && ssh-keygen -A \
 && useradd --create-home --shell /bin/bash cockpit \
 && usermod --password '*' cockpit

COPY sshd_config /etc/ssh/sshd_config.d/cockpit.conf
COPY --chown=cockpit:cockpit bashrc /home/cockpit/.bashrc
COPY entrypoint.sh /entrypoint.sh

EXPOSE 22
ENTRYPOINT ["/entrypoint.sh"]
