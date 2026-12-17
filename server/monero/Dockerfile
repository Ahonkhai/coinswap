# monero-wallet-rpc from the official Monero release, checked against the hash you supply.
# Take both values from https://www.getmonero.org/downloads/ (hashes.txt, signed by the Monero team),
# e.g. MONERO_VERSION=v0.18.4.0 and the SHA-256 listed there for monero-linux-x64-<version>.tar.bz2.
FROM debian:bookworm-slim
ARG MONERO_VERSION
ARG MONERO_SHA256
RUN if [ -z "$MONERO_VERSION" ] || [ -z "$MONERO_SHA256" ]; then echo 'Set MONERO_VERSION and MONERO_SHA256 in .env (see README)' >&2; exit 1; fi
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl bzip2 \
 && curl -fsSL -o /tmp/monero.tar.bz2 "https://downloads.getmonero.org/cli/monero-linux-x64-${MONERO_VERSION}.tar.bz2" \
 && echo "${MONERO_SHA256}  /tmp/monero.tar.bz2" | sha256sum -c - \
 && mkdir /tmp/monero && tar -xjf /tmp/monero.tar.bz2 -C /tmp/monero --strip-components=1 \
 && install -m 0755 /tmp/monero/monero-wallet-rpc /usr/local/bin/monero-wallet-rpc \
 && rm -rf /tmp/monero /tmp/monero.tar.bz2 \
 && apt-get purge -y curl bzip2 && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 1000 monero && mkdir /wallets && chown monero /wallets
COPY entrypoint.sh /entrypoint.sh
USER monero
ENTRYPOINT ["/bin/sh", "/entrypoint.sh"]
