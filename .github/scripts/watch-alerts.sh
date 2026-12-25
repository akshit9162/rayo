#!/bin/sh
# Mention opted-in publishers (data/watch.json) on one issue per site when Rayo sees their site change.
#   watch-alerts.sh <alerts.json from bin/changes.mjs --alerts>
set -eu
file=$1
label=site-watch
[ -s "$file" ] || exit 0
gh label create "$label" --color 0E8A16 --description "Changes Rayo saw on a watched site" 2>/dev/null || true
jq -c '.[]' "$file" | while read -r alert; do
  origin=$(printf '%s\n' "$alert" | jq -r .origin)
  mentions=$(printf '%s\n' "$alert" | jq -r '.handles | map("@" + .) | join(" ")')
  # network and detail are third-party text: only the watch.json handles may be live mentions.
  lines=$(printf '%s\n' "$alert" | jq -r 'def safe: .[0:300] | gsub("\\\\"; "\\\\") | gsub("&"; "&amp;") | gsub("@"; "@\u200b") | gsub("<"; "&lt;") | gsub("\\["; "\\[") | gsub("[\r\n]+"; " ");
    .events[:50][] | "- **\(.kind)** \(.network | safe): \(.detail | safe)"')
  body="$mentions Rayo's crawl on $(date -u +%F) saw:

$lines

Check the site: https://akshit9162.github.io/rayo/#check
Feed: https://akshit9162.github.io/rayo/feeds/$(echo "$origin" | sed -E 's#^https?://##; s#[^A-Za-z0-9.-]#-#g').xml
To stop these, remove your line from data/watch.json."
  title="Watch: $origin"
  num=$(gh issue list --label "$label" --state all --search "\"$title\" in:title" --json number,title --jq "map(select(.title == \"$title\"))[0].number // empty")
  if [ -n "$num" ]; then
    gh issue reopen "$num" >/dev/null 2>&1 || true
    gh issue comment "$num" --body "$body" || echo "::warning::the alert for $origin was not sent"
  else
    gh issue create --label "$label" --title "$title" --body "$body" || echo "::warning::the alert for $origin was not sent"
  fi
done
