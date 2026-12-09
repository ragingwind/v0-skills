# Refresh the v0 skill and add v2 workflows

This runbook lives at `docs/runbooks/v0-api-v2.md`.

The implementation steps are Step 5 of the runbook skill. Independent verification, fixes and rechecks, and any pull request check follow them.

## Scope

Fix v1 creation and credential reporting. Add v2 reads, writes, project import and ZIP download to the existing CLI. Update the skill, README and command reference. Keep v1 as the default, including offsets, version lookups, and the current output. Deployment, webhooks, billing, and native v0 skill management are outside the workflow.

## Inputs

- [Tracking issue and dependency graph](https://github.com/ragingwind/v0-skills/issues/2) and its six sub-issues.
- Read the CLI, live test script, installed skill guide and two README files. The base is `7528484` and the local runtime is Node 24.19.0.
- Read [the previous extraction refactor](https://github.com/ragingwind/v0-skills/pull/1), the profile-management change `a38982f`, and [the v1](https://api.v0.dev/v1/openapi.json) and [v2 OpenAPI contracts](https://v0.app/api/v2/openapi/json).
- `git ls-files '.github/workflows/*' '.circleci/*' '.gitlab-ci.yml' Jenkinsfile` returned no CI configuration. Use the local gates below. No staging v0 account is configured in the repository. Use synthetic fixtures for state-changing requests and the available session for read-only probes.
- The first account chat has no v1 versions. Live probes confirmed v2 reads on chats with files. A successful v2 ZIP download returned `application/zip` and ZIP bytes, although the schema lists a JSON media type.

## What must hold

| Behavior | Check |
| --- | --- |
| v1 remains the default and sends the documented create body | Real CLI against a fake v1 API, including the existing JSON shape |
| Key precedence remains unchanged and diagnostics mask key values | Temporary profiles and fake keys across each precedence tier |
| Supplied options that require a value fail before requests if incomplete | Missing flag values and valid counterparts against the same fixture |
| Opt-in v2 reads preserve pagination, file encoding, and history | Fixture scenarios and an authenticated live read smoke test |
| v2 writes return files and preserve the chat ID if the write succeeded | Fake sync responses and a failed subsequent file response |
| Import sends explicit project files and ZIP download preserves binary data | Text and binary project fixture, download signature and contents, and a pre-existing output file |
| The skill runs from the target project and describes the CLI accurately | Check documented commands, run Doctor's static checks and independent hostile verification |

## Implementation steps

1. [Fix v1 creation and credential diagnostics](https://github.com/ragingwind/v0-skills/issues/3). Correct the POST keys. Resolve credentials from profiles for imported functions as well as the CLI. Show a key source alongside masked configuration. Handle top-level help before authentication. Reject missing values on the existing API-key, profile, version, and privacy flags. Add a deterministic CLI suite in `skills/v0/scripts/v0.cli.test.js`. Let the live test choose a chat with valid source for file checks, and report when a suitable chat is unavailable. Add `--summary` to emit counts without printing IDs, filenames, or error bodies. The v1 scenarios below pass before v2 work starts.
2. [Add v2 reads](https://github.com/ragingwind/v0-skills/issues/4). Add `--api-version v2`. Route v2 list, detail, source, message list and message detail through a v2 module. Use `get_chat_list [limit]` and `get_message_list chat_id [limit]` with optional `--cursor`, and `get_message chat_id message_id`. Return the API's native lists and cursor. File lists omit source content and file reads match exact project-relative paths. Preserve the API's `encoding` field. Keep name search available and restrict full-account file-name scans to v1. Reject v1-only version operations in v2. Test both versions through the CLI.
3. [Add v2 generation and follow-ups](https://github.com/ragingwind/v0-skills/issues/5). Send the synchronous v2 create and message operations. Poll the returned message by ID if its file status is pending. Fetch source when the status is ready, or when the synchronous response has no file status. Stop on failed status or timeout and preserve chat and message IDs for recovery. The fixture checks the bodies, readiness, actual file retrieval and partial failure.
4. [Add project and ZIP transfer](https://github.com/ragingwind/v0-skills/issues/6). Use `create_chat_from_files project_dir file [files]` and `download_chat_files chat_id output.zip` under v2. Accept up to 100 explicit project-relative input files, validate that they resolve inside the supplied root, and preserve text and binary encodings. Refuse to overwrite the output. The fixture verifies upload contents, the bytes of a valid minimal ZIP, and malformed responses.
5. [Rewrite the skill](https://github.com/ragingwind/v0-skills/issues/7). Shorten `skills/v0/SKILL.md` to workflow instructions. Resolve its script path from the loaded skill while retaining the target project directory. Move command details to `skills/v0/scripts/README.md`, link from the root README, and prefer environment-backed profiles. Check each example and complete the Doctor static audit.
6. [Re-run and challenge the result](https://github.com/ragingwind/v0-skills/issues/8). Have a fresh agent rerun the gates and inspect documentation against the CLI. Reproduce, fix and recheck findings. Run Doctor's static checks and document each finding. For paid trigger and execution checks, obtain the user's choice on the proposed description, test queries and cost before starting those runs. Record fired counts and baseline comparison if approved, or list them as pending or skipped.

## Smoke test

From the repository root, run `node skills/v0/scripts/v0.js --help`. Expect exit 0, an API version flag, and the read/write commands. The deterministic suite also runs help with no credentials.

## Scenarios

Run from the repository root on `codex/v0-api-v2-workflows`. The CLI test suite uses synthetic credentials, starts child processes in a temporary directory, and replaces network calls with a fixture. For each filtered run, require a TAP subtest name that starts with the filter text in addition to exit 0. The authenticated read smoke test needs the session's v0 key and reports counts without IDs or source code.

| # | Run | Expect | Agent | Person |
| --- | --- | --- | --- | --- |
| 1 | `node --test --test-reporter=tap --test-name-pattern='^v1' skills/v0/scripts/v0.cli.test.js` | Exit 0. v1 create, follow-up, default reads, no-version case, and optional argument validation pass. | `^v1 named=8 # pass 8 # fail 0` | |
| 2 | `node --test --test-reporter=tap --test-name-pattern='^config' skills/v0/scripts/v0.cli.test.js` | Exit 0. Key source reports correctly for each tier, stored secrets are masked, and a missing key fails clearly. | `^config named=5 # pass 5 # fail 0` | |
| 3 | `node --test --test-reporter=tap --test-name-pattern='^v2 read' skills/v0/scripts/v0.cli.test.js` | Exit 0. A second page can be fetched, files preserve encoding, message IDs work, and invalid options and missing files return errors. | `^v2 read named=10 # pass 10 # fail 0` | |
| 4 | `node --test --test-reporter=tap --test-name-pattern='^v2 write' skills/v0/scripts/v0.cli.test.js` | Exit 0. Creation, follow-up, and post-write file failure pass. A failed POST performs no file GET. | `^v2 write named=7 # pass 7 # fail 0` | |
| 5 | `node --test --test-reporter=tap --test-name-pattern='^v2 transfer' skills/v0/scripts/v0.cli.test.js` | Exit 0. Selected files and ZIP contents match. Invalid paths, malformed ZIP data and existing output are reported. | `^v2 transfer named=7 # pass 7 # fail 0` | |
| 6 | `node skills/v0/scripts/v0.test.js --summary` | Exit 0. Live v1 read outcomes and skips appear without chat data. | `{"total":8,"passed":8,"failed":0,"skipped":0}` | |
| 7 | Run the v2 read smoke command below. | Reports list, detail, files and messages counts. An account with no suitable sample reports the reason and exits with status 2. | `{"listed":5,"details":1,"files":25,"messages":1}` | |

```sh
node <<'NODE'
const { spawnSync } = require('node:child_process');
function read(...args) {
  const result = spawnSync(process.execPath, ['skills/v0/scripts/v0.js', ...args, '--api-version', 'v2'], { encoding: 'utf8' });
  if (result.status !== 0) {
    if (/HTTP 404\b/.test(result.stderr)) return null;
    throw new Error('v2 read command failed: ' + args[0]);
  }
  return JSON.parse(result.stdout);
}
const list = read('get_chat_list', '5');
if (!Array.isArray(list?.chats) || !Object.hasOwn(list, 'cursor')) throw new Error('Invalid list');
const sample = list.chats.map(({ id }) => ({ id, files: read('get_file_list', id)?.files }))
  .find(({ files }) => files?.length);
if (!sample) {
  console.log('No listed chat has downloadable source');
  process.exit(2);
}
const detail = read('get_chat_details', sample.id);
const messages = read('get_message_list', sample.id, '1');
if (detail?.id !== sample.id || !Array.isArray(messages?.messages)) throw new Error('Invalid detail or message list');
console.log(JSON.stringify({ listed: list.chats.length, details: 1, files: sample.files.length, messages: messages.messages.length }));
NODE
```

## Local gates

- `node --test --test-reporter=tap skills/v0/scripts/v0.cli.test.js`

  ```text
  # tests 37
  # pass 37
  # fail 0
  ```

- `git diff --check HEAD`, with new runbook and source files marked intent-to-add

  ```text
  Exit 0 with no output.
  ```

- With `V0_SKILL_TOOLKIT_DIR` pointing to the installed skill-toolkit,
  `python3 -I "$V0_SKILL_TOOLKIT_DIR/scripts/check_limits.py" skills/v0/SKILL.md`

  ```text
  Exit 0 with no output.
  ```

- `claude plugin validate .`

  ```text
  Provides:
    ❯ skills: v0-skills:v0
  ✔ Validation passed
  ```

## Independent verification

- Draft review found that a message can finish before its files are saved and
  that Node can exit 0 when a test filter matches no subtests. The revised
  procedure checks file readiness and verifies the names of the filtered tests.
- Implementation review reproduced conflicting write flags, a null HTTP error
  body, an empty config object, a ZIP without its central directory, and stray
  progress text in mock-write summary mode. The independent recheck passed all
  37 tests, the syntax checks, and the skill and plugin checks.
- The final skill has 75 lines. The reference holds command details, while the
  skill tells the agent which workflow to use. Static Doctor and documentation
  checks cover links, command names, key handling, and target-directory use.
- An additional read-only CLI download saved a real v2 ZIP in a temporary
  directory. `unzip -tq` exited 0, and the byte count matched the CLI result.
- Claude trigger and baseline execution comparisons are pending user approval.
  Live v0 writes, marketplace installation, and pull request checks were
  outside the local verification. The plugin validator reports a missing icon
  as a catalog warning.

### Doctor trigger and execution inputs

| Should load the skill | Should use another workflow |
| --- | --- |
| 지난주 v0에서 만든 결제 페이지 채팅을 찾아줘. | 이 저장소에서 설정 화면을 구현해줘. |
| v0의 chat_abc에서 app/page.tsx만 보여줘. | @Sites로 공개 랜딩 페이지를 만들어줘. |
| 우리 앱의 폼 구성에 맞춰 v0로 설정 화면을 만들어줘. | Figma 시안의 색상과 간격을 정리해줘. |
| v0에서 만든 결제 화면에 모바일 레이아웃을 추가해줘. | v0랑 다른 UI 생성 서비스의 차이를 알려줘. |
| 이 Next.js 프로젝트를 v0로 가져오고 소스 ZIP을 받아줘. | Vercel에 이 프로젝트를 배포해줘. |

Run the ten trigger queries three times each with the revised plugin after
user approval. For the execution comparison, give both agents a separate
target directory and a synthetic v0 chat. Ask for one exact source path. Check
that the agent resolves the installed CLI, reports which API and source path
returned, and leaves target files untouched for a source-only request.
