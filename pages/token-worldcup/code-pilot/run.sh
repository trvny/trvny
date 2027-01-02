#!/usr/bin/env bash
# Build and run every implementation against the shared fixture.
# Usage: run.sh [language...]   (default: all)
set -u
cd "$(dirname "$0")" || exit
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
langs=("$@")
[ ${#langs[@]} -eq 0 ] && langs=(python javascript typescript ruby php perl go rust java csharp kotlin c cpp powershell)

run() {
  case $1 in
    python) "$(command -v python3 || command -v python)" -I python/main.py ;;
    javascript) node javascript/main.js ;;
    typescript) node typescript/main.ts ;;
    ruby) ruby ruby/main.rb ;;
    php) php php/main.php ;;
    perl) perl perl/main.pl ;;
    go) go run go/main.go ;;
    rust) rustc --edition 2024 -o "$work/rs" rust/main.rs && "$work/rs" ;;
    java) java java/Main.java ;;
    csharp) dotnet run csharp/Program.cs ;;
    kotlin) kotlinc kotlin/Main.kt -include-runtime -d "$work/kt.jar" >&2 && java -jar "$work/kt.jar" ;;
    c) gcc -std=c17 -Wall -Wextra -Werror -D_POSIX_C_SOURCE=200809L -o "$work/c" c/main.c && "$work/c" ;;
    cpp) g++ -std=c++20 -Wall -Wextra -Werror -o "$work/cpp" cpp/main.cpp && "$work/cpp" ;;
    powershell) pwsh -NoProfile -File powershell/main.ps1 ;;
    *) echo "unknown language $1" >&2; return 2 ;;
  esac
}

failed=0
for lang in "${langs[@]}"; do
  got=$(run "$lang" < input.csv | tr -d '\r')
  if [ "$got" = "$(tr -d '\r' < expected.txt)" ]; then
    echo "ok   $lang"
  else
    echo "FAIL $lang"
    diff <(echo "$got") <(tr -d '\r' < expected.txt)
    failed=1
  fi
done
exit $failed
