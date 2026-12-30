#!/bin/sh
set -eu
cd "$(dirname "$0")"
output=$(./fundflow demo)
printf '%s\n' "$output"
open "$(printf '%s\n' "$output" | tail -1)"
