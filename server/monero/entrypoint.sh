#!/bin/sh
# Starts monero-wallet-rpc for the API. It listens only on the private Docker network
# (no port is published), so it runs without an RPC password.
set -eu
: "${MONERO_DAEMON_ADDRESS:?Set MONERO_DAEMON_ADDRESS to your Monero node (host:port)}"
NET=""
[ "${NETWORK:-testnet}" = "mainnet" ] || NET="--stagenet"
exec monero-wallet-rpc $NET \
  --daemon-address "$MONERO_DAEMON_ADDRESS" \
  --wallet-dir /wallets \
  --rpc-bind-ip 0.0.0.0 --rpc-bind-port 18083 --confirm-external-bind \
  --disable-rpc-login \
  --non-interactive --log-level 0
