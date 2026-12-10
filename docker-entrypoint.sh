#!/bin/sh
# Starts as root only to give the non-root user the database directory: a
# freshly created Fly volume is owned by root. Then runs the command as nodejs.
set -e

if [ "$(id -u)" = "0" ]; then
  if [ -n "$DATABASE_PATH" ] && [ "$DATABASE_PATH" != ":memory:" ]; then
    dir=$(dirname "$DATABASE_PATH")
    mkdir -p "$dir"
    chown nodejs:nodejs "$dir"
  fi
  exec su-exec nodejs "$@"
fi

exec "$@"
