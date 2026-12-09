#!/bin/sh
# Keep one open issue while a scheduled job is failing, so its owner is told the day it breaks.
#   run-status.sh "<issue title>" <failed|passed>
# On failure: open the issue, or comment on the one already open. On success: close it.
# Needs GH_TOKEN with issues: write, and GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_RUN_ID from Actions.
set -eu
title=$1
state=$2
run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
label=job-failing
gh label create "$label" --color B60205 --description "A scheduled job is failing" 2>/dev/null || true
open=$(gh issue list --label "$label" --state open --search "\"$title\" in:title" --json number --jq '.[0].number // empty')

if [ "$state" = failed ]; then
  if [ -n "$open" ]; then
    gh issue comment "$open" --body "Failed again: $run"
  else
    gh issue create --label "$label" --title "$title" \
      --body "The scheduled run failed: $run

This issue stays open while the job keeps failing and closes itself on the next successful run."
  fi
elif [ -n "$open" ]; then
  gh issue close "$open" --comment "Passing again: $run"
fi
