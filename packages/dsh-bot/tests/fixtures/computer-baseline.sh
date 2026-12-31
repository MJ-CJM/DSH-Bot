#!/bin/sh
# Run as an ordinary assignment with approved inputs and automatic downloads disabled.
set -eu
test "$(id -un)" = bot-runner
test "$(id -u)" = 4102
test "$(stat -c %a /work)" = 700
test ! -w /
test ! -e /var/run/docker.sock
test ! -r /vault/inventory
grep -q ' /tmp .*noexec' /proc/mounts
grep -q ' /work .*nosuid,nodev' /proc/mounts
# Linux may create inactive tunnel devices even with Docker's network set to none.
awk 'NR > 1 && $2 == "00000000" {exit 1}' /proc/net/route
for state in /sys/class/net/*/operstate; do
  test "$state" = /sys/class/net/lo/operstate || test "$(cat "$state")" != up
done
test ! -e /work/previous
touch /work/previous
for cmd in $(cat /opt/commands.txt); do command -v "$cmd" >/dev/null; done

printf '{"name":"样例","n":42}\n' > input.json
git init -q -b main
git add input.json
git diff --cached --check
test "$(fd --type f --extension json)" = input.json
rg -q '样例' input.json
test "$(jq -r .n input.json)" = 42
test "$(sqlite3 :memory: 'SELECT 6*7;')" = 42
rsync -a input.json copy.json
cmp input.json copy.json
tar --zstd -cf rows.tar.zst input.json
tar --zstd -tf rows.tar.zst | grep -qx input.json
zip -q rows.zip input.json
unzip -tq rows.zip >/dev/null
printf '#!/bin/sh\nprintf "ok\\n"\n' > lint.sh
shellcheck lint.sh
test "$(bash lint.sh)" = ok

python3 -m venv env
env/bin/python -m pip --version >/dev/null
python -c 'import sqlite3, json; assert json.load(open("input.json"))["n"] == 42'
npm --version >/dev/null
printf 'import assert from "node:assert/strict"; import test from "node:test"; test("answer", () => { const n: number = 42; assert.equal(n, 6*7); });\n' > sample.mts
node --test sample.mts > node-test.log
pkg-config --exists sqlite3 openssl zlib libffi
printf '#include <Python.h>\nint main(void){return PY_MAJOR_VERSION != 3;}\n' > sample.c
gcc -Wall -Werror $(pkg-config --cflags python3) sample.c -o sample
./sample
printf '#include <iostream>\nint main() { std::cout << 6*7; }\n' > answer.cc
printf 'cmake_minimum_required(VERSION 3.16)\nproject(answer LANGUAGES CXX)\nadd_executable(answer answer.cc)\n' > CMakeLists.txt
cmake -S . -B build -G Ninja > cmake.log
cmake --build build > build.log
test "$(build/answer)" = 42
printf 'offline tools passed\n'
