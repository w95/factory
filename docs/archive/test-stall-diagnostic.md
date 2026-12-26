# Test stall diagnostic

## Fix verification

Test file `apps/web/src/components/home/home-ssr.test.tsx` taken from `origin/fix/home-ssr-self-contained` for these runs only; restored to HEAD afterwards. Each block: exit code, wall time, last 6 lines.

```
a exit 0 after 1s
bun test v1.4.5 (a7733435c)

 5 pass
 0 fail
 22 expect() calls
Ran 5 tests across 1 file. [769.00ms]
```

```
b exit 0 after 5s
This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act

 396 pass
 0 fail
 1229 expect() calls
Ran 396 tests across 52 files. [5.05s]
```

```
c exit 0 after 10s

 707 pass
 444 skip
 0 fail
 2060 expect() calls
Ran 1151 tests across 107 files. [9.11s]
```

```
d exit 1 after 78s

 3205 pass
 1698 skip
 4 fail
 11372 expect() calls
Ran 4907 tests across 330 files. [77.40s]
```

Failing tests in (d):

```
(fail) (unnamed) [89.49ms]
(fail) (unnamed) [62.28ms]
(fail) (unnamed) [77.23ms]
(fail) (unnamed) [65.53ms]
```

## F: dashboard subsets

```
CLAUDE_CODE_DISABLE_FEATURE_FLAGS CLAUDE_CODE_CHILD_SESSION AI_AGENT CLAUDE_CODE_SESSION_ID CLAUDE_PID CLAUDE_EFFORT CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC AGENT_BROWSER_NO_VERSION_CHECK CLAUDE_CODE_MESSAGING_SOCKET AGENT_BROWSER_EXECUTABLE_PATH CLAUDECODE CLAUDE_AGENT_SDK_VERSION CLAUDE_CODE_CHILD_NOTES_DIR CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_STARTUP_FAILURE_RESULTS CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_EXECPATH CLAUDE_CODE_MESSAGING_TOKEN 
[bun test apps/web/src/components] exit 124 after 50s; last file: apps/web/src/components/palette/palette.test.tsx:; last pass/fail: ; last line: This ensures that you're testing the behavior the user would see in the browser.
[bun test apps/web/src/components/palette] exit 0 after 1s; last file: apps/web/src/components/palette/palette.test.tsx:; last pass/fail: ; last line: Ran 25 tests across 4 files. [696.00ms]
[bun test apps/web/src/components/job apps/web/src/components/palette] exit 1 after 4s; last file: apps/web/src/components/palette/palette.test.tsx:; last pass/fail: (fail) the job's controls while another person holds it > the feed's live region stays mounted: hidden and empty while live, saying Reconnecting once ; last line: Ran 240 tests across 24 files. [4.21s]
[bun test apps/web/src/components/inbox apps/web/src/components/palette] exit 0 after 1s; last file: apps/web/src/components/palette/palette.test.tsx:; last pass/fail: ; last line: Ran 56 tests across 8 files. [1.56s]
[bun test apps/web/src/app apps/web/src/components/palette] exit 0 after 2s; last file: apps/web/src/components/palette/palette.test.tsx:; last pass/fail: ; last line: Ran 165 tests across 18 files. [1.86s]
[bun test apps/web/src/components/job/tabs.test.tsx apps/web/src/components/palette/palette.test.tsx] exit 0 after 1s; last file: apps/web/src/components/palette/palette.test.tsx:; last pass/fail: ; last line: Ran 10 tests across 2 files. [1054.00ms]
[env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u AGENT -u CLAUDE_AGENT_SDK_VERSION -u AI_AGENT bun test apps/web/src/components] exit 124 after 60s; last file: apps/web/src/components/home/home-ssr.test.tsx:; last pass/fail: (pass) homeSetupStep is the step /setup marks next, and stays quiet when only the first job or an optional step is left [0.59ms]; last line: apps/web/src/components/home/home-ssr.test.tsx:
```

Last 12 matching lines of the final run (components with agent env vars unset):

```
480:(pass) fuzzyScore > an empty query matches everything equally [0.02ms]
481:(pass) fuzzyScore > a prefix beats a word start, which beats a substring, which beats a subsequence [0.06ms]
482:(pass) fuzzyScore > it ignores case and matches letters in order across words [0.02ms]
483:(pass) fuzzyScore > letters scattered across a long title do not match, but a tight run later in it does [0.03ms]
484:(pass) rank > it drops items that do not match and puts the best first [0.05ms]
485:(pass) rank > a later field can carry the match [0.02ms]
486:(pass) rank > ties keep the input order [0.01ms]
488:apps/web/src/components/home/home-model.test.ts:
489:(pass) every starter has a bracketed placeholder for the composer to select [0.10ms]
490:(pass) dayPartAt splits the day at 5, 12 and 18, and calls the small hours night [0.03ms]
491:(pass) homeSetupStep is the step /setup marks next, and stays quiet when only the first job or an optional step is left [0.59ms]
493:apps/web/src/components/home/home-ssr.test.tsx:
```
## E: each directory alone

```
[apps/web] exit 124 after 90s; last file named: apps/web/src/components/palette/palette.test.tsx:; last line: This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.d
[apps/workflows] exit 0 after 3s; last file named: ; last line: Ran 881 tests across 59 files. [2.88s]
[packages/driver] exit 1 after 42s; last file named: packages/driver/src/bin/contained.test.ts:; last line: Ran 223 tests across 20 files. [41.41s]
[packages/sandbox] exit 0 after 0s; last file named: ; last line: Ran 52 tests across 5 files. [484.00ms]
[packages/github] exit 0 after 8s; last file named: ; last line: Ran 176 tests across 9 files. [7.97s]
[packages/sources] exit 0 after 1s; last file named: ; last line: Ran 189 tests across 13 files. [537.00ms]
[packages/testing] exit 0 after 13s; last file named: ; last line: Ran 18 tests across 3 files. [13.64s]
[apps/reconcile] exit 0 after 0s; last file named: ; last line: Ran 5 tests across 1 file. [127.00ms]
[tests] exit 0 after 1s; last file named: ; last line: Ran 92 tests across 5 files. [651.00ms]
```

Last 25 lines of stalled-apps_web.log:

```
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ScrollAreaRoot inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ScrollAreaRoot inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
```


## D: files after palette.test.tsx

```
ALL TOGETHER exit 0 after 4s; 6 lines; last: Ran 226 tests across 19 files. [3.21s]
apps/web/src/app/(dashboard)/settings/actions.test.ts exit 0 after 0s; last: Ran 18 tests across 1 file. [203.00ms]
apps/web/src/app/(dashboard)/repos/policy-action.test.ts exit 0 after 0s; last: Ran 15 tests across 1 file. [187.00ms]
apps/web/src/app/(dashboard)/repos/actions.test.ts exit 0 after 0s; last: Ran 25 tests across 1 file. [191.00ms]
apps/web/src/app/(dashboard)/health/base-snapshot-actions.test.ts exit 0 after 0s; last: Ran 6 tests across 1 file. [182.00ms]
apps/web/src/components/job/review/message.test.ts exit 0 after 0s; last: Ran 8 tests across 1 file. [42.00ms]
apps/web/src/components/job/review/lines.test.ts exit 0 after 0s; last: Ran 10 tests across 1 file. [5.00ms]
apps/web/src/components/job/review/code-review.test.tsx exit 0 after 3s; last: Ran 18 tests across 1 file. [2.63s]
apps/web/src/components/job/replay/model.test.ts exit 0 after 1s; last: Ran 28 tests across 1 file. [484.00ms]
apps/web/src/components/job/replay/agent-text.test.ts exit 0 after 0s; last: Ran 8 tests across 1 file. [158.00ms]
apps/web/src/components/job/replay/run-replay.test.tsx exit 0 after 0s; last: Ran 28 tests across 1 file. [670.00ms]
apps/web/src/app/(dashboard)/settings/harnesses/actions.test.ts exit 0 after 1s; last: Ran 8 tests across 1 file. [176.00ms]
apps/web/src/app/(dashboard)/settings/mcp/actions.test.ts exit 0 after 0s; last: Ran 5 tests across 1 file. [184.00ms]
apps/web/src/app/(dashboard)/settings/members/actions.test.ts exit 0 after 0s; last: Ran 8 tests across 1 file. [276.00ms]
apps/web/src/app/(dashboard)/settings/account/actions.test.ts exit 0 after 0s; last: Ran 8 tests across 1 file. [179.00ms]
apps/web/src/app/(dashboard)/setup/linear/actions.test.ts exit 0 after 0s; last: Ran 9 tests across 1 file. [168.00ms]
apps/web/src/app/(dashboard)/setup/slack/actions.test.ts exit 0 after 1s; last: Ran 12 tests across 1 file. [170.00ms]
apps/web/src/app/(dashboard)/setup/github-app/actions.test.ts exit 0 after 0s; last: Ran 4 tests across 1 file. [184.00ms]
apps/web/src/app/(dashboard)/setup/github-app/webhook-copy.test.ts exit 0 after 0s; last: Ran 3 tests across 1 file. [5.00ms]
apps/web/src/app/(dashboard)/setup/encryption-key/actions.test.ts exit 0 after 0s; last: Ran 5 tests across 1 file. [185.00ms]
```

## A: last test files in the timed-out full run

```
14:packages/driver/src/bin/lens-contained.test.ts:
30:packages/driver/src/bin/exec-command.test.ts:
45:packages/driver/src/bin/screenshots.test.ts:
60:packages/driver/src/bin/contained.test.ts:
75:apps/web/src/components/inbox/inbox-list.test.tsx:
117:apps/web/src/components/job/sandbox-question.test.tsx:
179:apps/web/src/components/job/tabs.test.tsx:
211:apps/web/src/components/palette/palette.test.tsx:
11
261 /tmp/diag/test.log
s that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to TabsList inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act

apps/web/src/components/palette/palette.test.tsx:
An update to ScrollAreaRoot inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ScrollAreaRoot inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ScrollAreaRoot inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ScrollAreaRoot inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
An update to ScrollAreaRoot inside a test was not wrapped in act(...).

When testing, code that causes React state updates should be wrapped into act(...):

act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
```

## B: last file in the log and the next file in sorted order

```
apps/web/src/components/palette/palette.test.tsx exit 0 after 1s

 5 pass
 0 fail
 19 expect() calls
Ran 5 tests across 1 file. [630.00ms]

apps/web/src/components/palette/rank.test.ts exit 0 after 0s

 7 pass
 0 fail
 17 expect() calls
Ran 7 tests across 1 file. [5.00ms]
```

## C

Not run: neither file in B exited 124.

## env.txt

```
bun 1.4.5
nproc 2
Mem:            3939         742        1890           0        1555        3197
uid=1001(runner) gid=1001(runner) groups=1001(runner)
x86_64
```

## result.txt

```
exit 124 after 600s
act(() => {
  /* fire events that update state */
});
/* assert on the output */

This ensures that you're testing the behavior the user would see in the browser. Learn more at https://react.dev/link/wrap-tests-with-act
4
```

## ps-before.txt

```
  PID  PPID %CPU ELAPSED COMMAND
  771   751 14.8       9 /opt/factory/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude --output-format stream-json --verbose --input-format stream-json --permission-prompt-tool=stdio --allowedTools=Skill(factory:factory),Skill(pstack:poteto-mode),Skill(pstack:how),Skill(pstack:why),Skill(pstack:tdd),Skill(pstack:architect),Skill(pstack:figure-it-out),Skill(pstack:fix-ci),Skill(pstack:fix-merge-conflicts),Skill(pstack:unslop),Skill(pstack:deslop),Skill(pstack:no-comments),Skill(pstack:technical-writing),Skill(pstack:typescript-best-practices),Skill(pstack:show-me-your-work),Skill(pstack:principle-attack-the-premise),Skill(pstack:principle-boundary-discipline),Skill(pstack:principle-build-the-lever),Skill(pstack:principle-encode-lessons-in-structure),Skill(pstack:principle-exhaust-the-design-space),Skill(pstack:principle-experience-first),Skill(pstack:principle-explain-the-number),Skill(pstack:principle-fix-root-causes),Skill(pstack:principle-foundational-thinking),Skill(pstack:principle-guard-the-context-window),Skill(pstack:principle-laziness-protocol),Skill(pstack:principle-make-operations-idempotent),Skill(pstack:principle-migrate-callers-then-delete-legacy-apis),Skill(pstack:principle-minimize-reader-load),Skill(pstack:principle-model-the-domain),Skill(pstack:principle-never-block-on-the-human),Skill(pstack:principle-outcome-oriented-execution),Skill(pstack:principle-prove-it-works),Skill(pstack:principle-redesign-from-first-principles),Skill(pstack:principle-separate-before-serializing-shared-state),Skill(pstack:principle-sequence-verifiable-units),Skill(pstack:principle-subtract-before-you-add),Skill(pstack:principle-test-behavior-not-implementation),Skill(pstack:principle-type-system-discipline) --disallowedTools=Workflow,AskUserQuestion --tools=default --setting-sources=user,project,local --permission-mode=auto --allow-dangerously-skip-permissions --include-partial-messages --await-initialize --plugin-dir=/opt/factory/skills --plugin-dir=/opt/factory/pstack/plugins/pstack --session-id=b97e9d7a-f273-44e9-85fa-c6a90e4a19eb --replay-user-messages
  751   740  6.6      10 node /usr/local/bin/claude-agent-acp
  795   771  2.1       8 node /opt/factory/driver/b5469e219137/mcp-bridge.mjs
  740     1  1.9      10 /usr/bin/node /opt/factory/driver/b5469e219137/driver.mjs run turn_2idgspjsumhy3nt34iaweone
  758   633  1.0      10 node /opt/factory/driver/b5469e219137/driver.mjs follow turn_2idgspjsumhy3nt34iaweone --after 0 --max-ms 600000
  794   771  0.7       8 node /opt/factory/driver/b5469e219137/report-mcp.mjs
   21     2  0.2      41 [migration/1]
  633     1  0.1      41 /opt/render/sandboxserver/sandboxserver
   48     2  0.0      41 [kworker/u8:2-flush-254:0]
   41     2  0.0      41 [kworker/1:1-events]
   11     2  0.0      41 [kworker/0:1-events]
  628     2  0.0      41 [jbd2/vda-8]
    1     0  0.0      41 /opt/render/sandboxserver/init -- /opt/render/sandboxserver/sandboxserver
   45     2  0.0      41 [kworker/1:1H-kblockd]
   12     2  0.0      41 [kworker/u8:0-events_unbound]
    2     0  0.0      41 [kthreadd]
    3     2  0.0      41 [pool_workqueue_release]
    4     2  0.0      41 [kworker/R-rcu_gp]
    5     2  0.0      41 [kworker/R-sync_wq]
    6     2  0.0      41 [kworker/R-kvfree_rcu_reclaim]
    7     2  0.0      41 [kworker/R-slub_flushwq]
    8     2  0.0      41 [kworker/R-netns]
    9     2  0.0      41 [kworker/0:0-events]
   10     2  0.0      41 [kworker/0:0H-events_highpri]
```

## ps-after.txt

```
  PID  PPID %CPU ELAPSED COMMAND
  771   751  0.8     614 /opt/factory/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude --output-format stream-json --verbose --input-format stream-json --permission-prompt-tool=stdio --allowedTools=Skill(factory:factory),Skill(pstack:poteto-mode),Skill(pstack:how),Skill(pstack:why),Skill(pstack:tdd),Skill(pstack:architect),Skill(pstack:figure-it-out),Skill(pstack:fix-ci),Skill(pstack:fix-merge-conflicts),Skill(pstack:unslop),Skill(pstack:deslop),Skill(pstack:no-comments),Skill(pstack:technical-writing),Skill(pstack:typescript-best-practices),Skill(pstack:show-me-your-work),Skill(pstack:principle-attack-the-premise),Skill(pstack:principle-boundary-discipline),Skill(pstack:principle-build-the-lever),Skill(pstack:principle-encode-lessons-in-structure),Skill(pstack:principle-exhaust-the-design-space),Skill(pstack:principle-experience-first),Skill(pstack:principle-explain-the-number),Skill(pstack:principle-fix-root-causes),Skill(pstack:principle-foundational-thinking),Skill(pstack:principle-guard-the-context-window),Skill(pstack:principle-laziness-protocol),Skill(pstack:principle-make-operations-idempotent),Skill(pstack:principle-migrate-callers-then-delete-legacy-apis),Skill(pstack:principle-minimize-reader-load),Skill(pstack:principle-model-the-domain),Skill(pstack:principle-never-block-on-the-human),Skill(pstack:principle-outcome-oriented-execution),Skill(pstack:principle-prove-it-works),Skill(pstack:principle-redesign-from-first-principles),Skill(pstack:principle-separate-before-serializing-shared-state),Skill(pstack:principle-sequence-verifiable-units),Skill(pstack:principle-subtract-before-you-add),Skill(pstack:principle-test-behavior-not-implementation),Skill(pstack:principle-type-system-discipline) --disallowedTools=Workflow,AskUserQuestion --tools=default --setting-sources=user,project,local --permission-mode=auto --allow-dangerously-skip-permissions --include-partial-messages --await-initialize --plugin-dir=/opt/factory/skills --plugin-dir=/opt/factory/pstack/plugins/pstack --session-id=b97e9d7a-f273-44e9-85fa-c6a90e4a19eb --replay-user-messages
 4081   633  0.8      14 node /opt/factory/driver/b5469e219137/driver.mjs follow turn_2idgspjsumhy3nt34iaweone --after 12 --max-ms 600000
  740     1  0.4     615 /usr/bin/node /opt/factory/driver/b5469e219137/driver.mjs run turn_2idgspjsumhy3nt34iaweone
  751   740  0.1     615 node /usr/local/bin/claude-agent-acp
  795   771  0.0     613 node /opt/factory/driver/b5469e219137/mcp-bridge.mjs
  633     1  0.0     646 /opt/render/sandboxserver/sandboxserver
   21     2  0.0     646 [migration/1]
  794   771  0.0     613 node /opt/factory/driver/b5469e219137/report-mcp.mjs
   41     2  0.0     646 [kworker/1:1-mm_percpu_wq]
   11     2  0.0     646 [kworker/0:1-mm_percpu_wq]
    1     0  0.0     646 /opt/render/sandboxserver/init -- /opt/render/sandboxserver/sandboxserver
  628     2  0.0     646 [jbd2/vda-8]
   45     2  0.0     646 [kworker/1:1H-kblockd]
   36     2  0.0     646 [kcompactd0]
   15     2  0.0     646 [rcu_preempt]
  209     2  0.0     646 [kworker/u8:3-iou_exit]
   66     2  0.0     646 [kswapd0]
   12     2  0.0     646 [kworker/u8:0-iou_exit]
   14     2  0.0     646 [ksoftirqd/0]
   22     2  0.0     646 [ksoftirqd/1]
   26     2  0.0     646 [kworker/u8:1-iou_exit]
    2     0  0.0     646 [kthreadd]
    3     2  0.0     646 [pool_workqueue_release]
    4     2  0.0     646 [kworker/R-rcu_gp]
    5     2  0.0     646 [kworker/R-sync_wq]
    6     2  0.0     646 [kworker/R-kvfree_rcu_reclaim]
    7     2  0.0     646 [kworker/R-slub_flushwq]
    8     2  0.0     646 [kworker/R-netns]
   10     2  0.0     646 [kworker/0:0H-events_highpri]
   13     2  0.0     646 [kworker/R-mm_percpu_wq]
   16     2  0.0     646 [rcu_exp_par_gp_kthread_worker/0]
   17     2  0.0     646 [rcu_exp_gp_kthread_worker]
   18     2  0.0     646 [migration/0]
   19     2  0.0     646 [cpuhp/0]
   20     2  0.0     646 [cpuhp/1]
   23     2  0.0     646 [kworker/1:0-slub_flushwq]
   24     2  0.0     646 [kworker/1:0H-events_highpri]
   27     2  0.0     646 [kdevtmpfs]
   28     2  0.0     646 [kworker/R-inet_frag_wq]
```

## parts.txt

```
packages/core exit 0 after 2s; last line: Ran 1477 tests across 54 files. [1.55s]
packages/events exit 0 after 0s; last line: Ran 78 tests across 5 files. [105.00ms]
packages/db exit 0 after 0s; last line: Ran 565 tests across 49 files. [192.00ms]
```

Note: parts.txt holds only the per-directory runs that finished before the diagnostic session was stopped (3 of 12 directories).
