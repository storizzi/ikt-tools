# The functions IKT's generated Bash calls. IKT ships no Bash runtime: a project
# that compiles suites to Bash supplies these itself. This is a small, working
# set for this app (bash 3.2+, curl, jq).
#
#   API_URL=http://localhost:3000 bash -c 'source helpers/ikt-bash.sh; source generated/bash/api/todos.sh; ikt_summary'
#
# What the generated code calls, and what each does here:
#   api_call METHOD PATH [JSON]     curl; prints the response body; fails on a non-2xx status
#   run_setup FN / run_teardown FN  the suite's before / after
#   run_test "name" "action-ids" FN one test: prints ok / FAIL
#   assert_equal ACTUAL EXPECTED    assert_not_empty VALUE   assert_is_json VALUE
#   assert_shape JSON SPEC          assert_status_error ERR STATUS
# Results are also appended to $IKT_RESULTS_FILE (one "status<TAB>name<TAB>detail" line per test).

RED=$'\033[31m'
NC=$'\033[0m'
IKT_PASSED=0
IKT_FAILED=0
IKT_SETUP_FAILED=""
IKT_SUITE="${IKT_SUITE:-bash}"
# The status of the last request. It goes through a file because the generated
# code makes some calls in a subshell `( … )`, which can't set a variable for us.
IKT_STATUS_FILE="${IKT_STATUS_FILE:-$(mktemp -t ikt-status.XXXXXX)}"

api_call() {
  local method="$1" path="$2" body="$3" out status
  if [ -n "$body" ]; then
    out=$(curl -sS -X "$method" -H 'content-type: application/json' --data "$body" -w '\n%{http_code}' "$API_URL$path")
  else
    out=$(curl -sS -X "$method" -w '\n%{http_code}' "$API_URL$path")
  fi || return 1
  status="${out##*$'\n'}"
  echo "$status" > "$IKT_STATUS_FILE"
  echo "${out%$'\n'*}"
  [ "$status" -ge 200 ] && [ "$status" -lt 300 ]
}

_ikt_record() {   # status name detail
  [ -n "$IKT_RESULTS_FILE" ] && printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$IKT_RESULTS_FILE"
  return 0
}

run_setup() {
  if ! "$1" > /dev/null; then IKT_SETUP_FAILED="$1 failed"; fi
}

run_teardown() {
  "$1" > /dev/null || echo "  (teardown $1 failed)"
}

run_test() {
  local name="$1" output
  if [ -n "$IKT_SETUP_FAILED" ]; then
    echo "  FAIL $IKT_SUITE › $name — $IKT_SETUP_FAILED"
    IKT_FAILED=$((IKT_FAILED + 1)); _ikt_record fail "$name" "$IKT_SETUP_FAILED"; return
  fi
  # The test's own stdout (e.g. an uncaptured api_call) is kept, and shown only on failure.
  if output=$("$3" 2>&1); then
    echo "  ok   $IKT_SUITE › $name"
    IKT_PASSED=$((IKT_PASSED + 1)); _ikt_record pass "$name" ""
  else
    echo "  FAIL $IKT_SUITE › $name"
    echo "$output" | grep -v '^{' | sed 's/^/       /'
    IKT_FAILED=$((IKT_FAILED + 1)); _ikt_record fail "$name" "$(echo "$output" | grep 'ASSERT' | head -1)"
  fi
}

_ikt_fail() { echo "  ${RED}ASSERT FAIL: $1${NC}"; return 1; }

assert_equal() {
  [ "$1" = "$2" ] || _ikt_fail "${3:-expected \"$2\", got \"$1\"}"
}

assert_not_empty() {
  [ -n "$1" ] && [ "$1" != "[]" ] && [ "$1" != "{}" ] && [ "$1" != "null" ] || _ikt_fail "${2:-expected a value, got \"$1\"}"
}

assert_is_json() {
  echo "$1" | jq -e . > /dev/null 2>&1 || _ikt_fail "${2:-not JSON: $1}"
}

# assert_shape '{"id":"1",...}' '{"id":"string","due":"string?"}' - top-level keys only.
assert_shape() {
  local problems
  problems=$(jq -rn --argjson v "$1" --argjson s "$2" '
    [ $s | to_entries[] | .key as $k | (.value | tostring) as $t
      | ($t | endswith("?")) as $opt | ($t | rtrimstr("?") | split("|")) as $types
      | if ($v | has($k) | not) or $v[$k] == null
        then (if $opt then empty else "missing: \($k)" end)
        else ($v[$k] | type) as $got
          | if ($types | index($got)) or ($types | index("any")) then empty
            else "wrong type: \($k) is \($got), expected \($t)" end
        end ] | join("; ")') || return 1
  [ -z "$problems" ] || _ikt_fail "$problems"
}

# The generated code passes the error text, but the status is what matters: read
# the one the last api_call recorded.
assert_status_error() {
  local got
  got=$(cat "$IKT_STATUS_FILE" 2>/dev/null)
  [ "$got" = "$2" ] || _ikt_fail "${3:-expected status $2, got ${got:-none}}"
}

ikt_summary() {
  echo ""
  echo "$IKT_PASSED passed, $IKT_FAILED failed"
  [ "$IKT_FAILED" -eq 0 ]
}
