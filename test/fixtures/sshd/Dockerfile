# A throwaway sshd for the end-to-end tests: Debian, bash as login shell, a noisy .bashrc, git and node,
# plus the scripted ACP agent (/opt/acp/fake-agent.mjs). Public-key login only; the key arrives at run
# time in AUTHORIZED_KEY. Build context is test/fixtures, with ACP_SDK_VERSION taken from package.json.
# The same key also opens zshuser, dashuser and fishuser: the login shells the runner is tried on.
FROM node:22-bookworm-slim

ARG ACP_SDK_VERSION

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server git procps ca-certificates zsh fish \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd \
 && ssh-keygen -A \
 && useradd --create-home --shell /bin/bash cockpit \
 && useradd --create-home --shell /usr/bin/zsh zshuser \
 && useradd --create-home --shell /bin/dash dashuser \
 && useradd --create-home --shell /usr/bin/fish fishuser \
 && for user in cockpit zshuser dashuser fishuser; do usermod --password '*' "$user"; done

RUN test -n "$ACP_SDK_VERSION" \
 && npm install --no-audit --no-fund --prefix /opt/acp "@agentclientprotocol/sdk@${ACP_SDK_VERSION}"

# The real agent CLIs, for the gated tests that use them (build with REAL_AGENTS=1); the plain e2e image leaves them out.
ARG REAL_AGENTS=
ARG GEMINI_CLI_VERSION=0.68.0
ARG CLAUDE_ADAPTER_VERSION=0.106.0
RUN if [ -n "$REAL_AGENTS" ]; then npm install -g --no-audit --no-fund "@google/gemini-cli@${GEMINI_CLI_VERSION}" "@agentclientprotocol/claude-agent-acp@${CLAUDE_ADAPTER_VERSION}"; fi

COPY sshd/sshd_config /etc/ssh/sshd_config.d/cockpit.conf
COPY --chown=cockpit:cockpit sshd/bashrc /home/cockpit/.bashrc
COPY sshd/entrypoint.sh /entrypoint.sh
COPY fake-agent.mjs /opt/acp/fake-agent.mjs

EXPOSE 22
ENTRYPOINT ["/entrypoint.sh"]
