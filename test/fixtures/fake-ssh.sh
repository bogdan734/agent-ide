#!/bin/sh
# Stands in for ssh in offline tests: logs its argv, then runs the remote command on this machine.
# Test hooks arrive as -o options, so tests need no shared environment:
#   -o FakeLog=<file>    append one line per call, each argument ended by a NUL
#   -o FakeNoise=<text>  print text (printf %b) before the command, like a login banner
prev=
log=
noise=
for arg in "$@"; do
  if [ "$prev" = -o ]; then
    case $arg in
      FakeLog=*) log=${arg#FakeLog=} ;;
      FakeNoise=*) noise=${arg#FakeNoise=} ;;
    esac
  fi
  prev=$arg
done
if [ -n "$log" ]; then
  { printf '%s\0' "$@"; printf '\n'; } >> "$log"
fi

while [ $# -gt 0 ]; do
  case $1 in
    -O) [ "$2" = exit ] && exit 0; shift 2 ;;
    -o|-p|-i|-l|-F|-J) shift 2 ;;
    --) shift; break ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift # the destination
[ -n "$noise" ] && printf '%b' "$noise"
exec sh -c "$*"
