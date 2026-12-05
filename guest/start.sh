#!/bin/sh
set -eu
# Refuse to acknowledge writes if the persistent data disk failed to mount.
mountpoint -q /data || exit 1
umask 077
mkdir -p /data/kodama /run/kodama/home/.codex /run/kodama/work
chown -R 1000:1000 /run/kodama
chown 1000:1000 /data/kodama
