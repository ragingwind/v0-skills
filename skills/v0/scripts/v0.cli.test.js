const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const test = require('node:test')

const cli = path.join(__dirname, 'v0.js')
const syntheticKey = 'v0-synthetic-env-key'
const profileKey = 'v0-synthetic-profile-key'
const legacyTestDirs = []

process.once('exit', () => {
  for (const dir of legacyTestDirs) fs.rmSync(dir, { recursive: true, force: true })
})

// Stubs every fetch in the subprocess. Unexpected or skipped requests fail closed.
function runCli(t, args, {
  requests = [], profiles = {}, activeProfile = 'default', env = {}, prepare, entry = cli,
  expiredTimeout = false, expireV1Poll = false
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v0-cli-test-'))
  if (typeof t.after === 'function') {
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  } else {
    legacyTestDirs.push(dir)
  }
  const fixture = path.join(dir, 'fetch.cjs')
  const trace = path.join(dir, 'requests.ndjson')
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ profiles, activeProfile }))
  fs.writeFileSync(fixture, `
    const fs = require('node:fs');
    const assert = require('node:assert/strict');
    const requests = ${JSON.stringify(requests)};
    if (${expiredTimeout}) AbortSignal.timeout = () => AbortSignal.abort();
    if (${expireV1Poll}) {
      let time = Date.now();
      Date.now = () => time;
      const schedule = globalThis.setTimeout;
      globalThis.setTimeout = (callback, _delay, ...args) => {
        time += 200_000;
        return schedule(callback, 0, ...args);
      };
    }
    let index = 0;
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(input);
      const call = { method: init.method || 'GET', url: url.href };
      const authorization = new Headers(init.headers).get('authorization');
      if (authorization) call.authorization = authorization;
      if (init.body) call.body = JSON.parse(init.body);
      fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(call) + '\\n');
      const expected = requests[index++];
      assert.ok(expected, 'Unexpected fixture request: ' + call.method + ' ' + call.url);
      assert.equal(url.origin, 'https://api.v0.dev');
      assert.equal(call.method, expected.method || 'GET');
      assert.equal(url.pathname + url.search, expected.path);
      if (expected.key) assert.equal(call.authorization, 'Bearer ' + expected.key);
      assert.deepEqual(call.body, expected.body);
      const status = expected.status || 200;
      if (expected.responseBase64 !== undefined) {
        return new Response(Buffer.from(expected.responseBase64, 'base64'), {
          status, headers: expected.responseHeaders
        });
      }
      return Response.json(expected.response, { status, headers: expected.responseHeaders });
    };
  `)
  if (prepare) prepare(dir)
  const result = spawnSync(process.execPath, ['--require', fixture, entry, ...args], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      V0_API_KEY: syntheticKey,
      V0_CONFIG_DIR: dir,
      ...env
    },
    encoding: 'utf8',
    timeout: 10_000
  })
  assert.ifError(result.error)
  const calls = fs.existsSync(trace)
    ? fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    : []
  assert.equal(calls.length, requests.length, `${result.stdout}\n${result.stderr}`)
  return { ...result, calls, dir }
}

function output(result) {
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  return JSON.parse(result.stdout)
}

const chatId = 'chat_fixture'
const versionId = 'version_fixture'
const versionPath = `/v1/chats/${chatId}/versions`
const completed = { id: versionId, status: 'completed' }
const files = [
  { name: 'app.tsx', content: '// synthetic source' },
  { name: 'pending.tsx', content: 'GENERATING' },
  { name: 'empty.txt', content: '   ' }
]

test('v1 create sends documented message and privacy, then returns version files', t => {
  const result = runCli(t, ['create_chat', 'fixture prompt', '--privacy', 'private'], {
    requests: [
      { path: '/v1/chats', method: 'POST', key: syntheticKey,
        body: { message: 'fixture prompt', chatPrivacy: 'private' }, response: { id: chatId } },
      { path: versionPath, response: { data: [completed] } },
      { path: `${versionPath}/${versionId}?includeDefaultFiles=true`,
        response: { id: versionId, demoUrl: 'https://example.invalid/preview', files: files.slice(0, 1) } }
    ]
  })
  assert.deepEqual(output(result), {
    chatId, versionId, demoUrl: 'https://example.invalid/preview',
    files: [{ name: 'app.tsx', lang: 'typescript', source: '// synthetic source' }]
  })
})

test('v1 follow-up waits for a new version and keeps the JSON result', t => {
  const result = runCli(t, ['send_message', chatId, 'fixture follow-up'], {
    requests: [
      { path: versionPath, response: { data: [{ id: 'previous_version', status: 'completed' }] } },
      { path: `/v1/chats/${chatId}/messages`, method: 'POST',
        body: { message: 'fixture follow-up' }, response: { id: 'message_fixture' } },
      { path: versionPath, response: { data: [completed] } },
      { path: `${versionPath}/${versionId}?includeDefaultFiles=true`,
        response: { id: versionId, files: files.slice(0, 1) } }
    ]
  })
  assert.deepEqual(output(result), {
    chatId, versionId, demoUrl: null,
    files: [{ name: 'app.tsx', lang: 'typescript', source: '// synthetic source' }]
  })
})

test('v1 keeps option text inside messages and supports an explicit end of options', t => {
  const inputs = [
    { words: ['Please', 'document', '--api-version', 'v2', 'usage'], key: syntheticKey },
    { words: ['--', 'Please', 'document', '--api-version', 'v2'], key: profileKey, options: ['--profile', 'team'] }
  ]
  for (const { words, key, options = [] } of inputs) {
    const message = words.filter(word => word !== '--').join(' ')
    const result = runCli(t, [...options, 'send_message', chatId, ...words], {
      profiles: { team: { key: profileKey } },
      requests: [
        { path: versionPath, key, response: { data: [{ id: 'previous_version', status: 'completed' }] } },
        { path: `/v1/chats/${chatId}/messages`, method: 'POST', key,
          body: { message }, response: { id: 'message_fixture' } },
        { path: versionPath, key, response: { data: [completed] } },
        { path: `${versionPath}/${versionId}?includeDefaultFiles=true`, key,
          response: { id: versionId, files: files.slice(0, 1) } }
      ]
    })
    assert.equal(output(result).chatId, chatId)
  }
})

test('v1 creation and follow-up retain the accepted chat ID when polling times out', t => {
  const pending = { path: versionPath, response: { data: [{ id: 'pending_version', status: 'pending' }] } }
  const writes = [
    { args: ['create_chat', 'fixture prompt'], requests: [
      { path: '/v1/chats', method: 'POST', body: { message: 'fixture prompt' }, response: { id: chatId } }
    ] },
    { args: ['send_message', chatId, 'fixture follow-up'], requests: [
      { path: versionPath, response: { data: [completed] } },
      { path: `/v1/chats/${chatId}/messages`, method: 'POST',
        body: { message: 'fixture follow-up' }, response: { id: 'message_fixture' } }
    ] }
  ]
  for (const { args, requests } of writes) {
    const result = runCli(t, args, { expireV1Poll: true, requests: [...requests, pending] })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, new RegExp(`accepted the write for chat ${chatId}.*timed out`, 'i'))
  }
})

test('v1 list defaults to offset pagination and preserves its response envelope', t => {
  const response = { object: 'list', data: [{ id: chatId, name: 'Fixture chat' }] }
  const result = runCli(t, ['get_chat_list'], {
    requests: [{ path: '/v1/chats?limit=10&offset=0', response }]
  })
  assert.deepEqual(output(result), response)
})

test('v1 file lookup falls back to a completed version and omits empty and generating files', t => {
  const result = runCli(t, ['get_file_content', chatId, 'app.tsx'], {
    requests: [
      { path: versionPath, response: { data: [{ id: 'pending_version', status: 'pending' }, completed] } },
      { path: `${versionPath}/${versionId}?includeDefaultFiles=true`, response: { id: versionId, files } }
    ]
  })
  assert.deepEqual(output(result), {
    versionId, fallback: true, filtered: 2,
    files: [{ name: 'app.tsx', lang: 'typescript', source: '// synthetic source' }]
  })
})

test('v1 empty version list fails clearly and makes no file request', t => {
  const result = runCli(t, ['get_file_list', chatId], {
    requests: [{ path: versionPath, response: { data: [] } }]
  })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /no versions/i)
})

test('config unauthenticated top-level help exits successfully', t => {
  const result = runCli(t, ['--help'], { env: { V0_API_KEY: undefined } })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Usage:.*v0\.js/)
  assert.equal(result.stderr, '')
})

test('config diagnostics report each effective key source without printing any key', t => {
  const configs = {
    activeProfile: 'team',
    profiles: { team: { key: profileKey }, alternate: { key: 'env://V0_TEST_ALTERNATE_KEY' } }
  }
  const alternateKey = 'v0-synthetic-alternate-key'
  const overrideKey = 'v0-synthetic-flag-key'
  const options = [
    { args: [], env: {}, keySource: 'V0_API_KEY', keyProfile: null },
    { args: ['--profile', 'alternate'], env: { V0_TEST_ALTERNATE_KEY: alternateKey },
      keySource: '--profile', keyProfile: 'alternate' },
    { args: ['--api-key', overrideKey, '--profile', 'team'], env: {},
      keySource: '--api-key', keyProfile: null },
    { args: [], env: { V0_API_KEY: undefined }, keySource: 'active profile', keyProfile: 'team' }
  ]
  for (const { args, env, keySource, keyProfile } of options) {
    const result = runCli(t, ['config', 'show', ...args], { ...configs, env })
    const config = output(result)
    assert.equal(config.keySource, keySource)
    assert.equal(config.keyProfile, keyProfile)
    for (const key of [syntheticKey, profileKey, alternateKey, overrideKey]) {
      assert.ok(!result.stdout.includes(key), 'config show exposed a synthetic credential')
    }
  }
  const unconfigured = output(runCli(t, ['config', 'show'], { env: { V0_API_KEY: undefined } }))
  assert.equal(unconfigured.keySource, null)
  assert.equal(unconfigured.keyProfile, null)
})

test('config key selection sends the same credential that diagnostics describe', t => {
  const profiles = { team: { key: profileKey } }
  const activeProfile = 'team'
  const flagKey = 'v0-synthetic-flag-key'
  const selection = [
    { args: [], key: syntheticKey },
    { args: ['--profile', 'team'], key: profileKey },
    { args: ['--api-key', flagKey, '--profile', 'team'], key: flagKey },
    { args: [], key: profileKey, env: { V0_API_KEY: undefined } }
  ]
  for (const { args, key, env } of selection) {
    const result = runCli(t, ['get_chat_list', ...args], {
      profiles, activeProfile, env,
      requests: [{ path: '/v1/chats?limit=10&offset=0', key, response: { data: [] } }]
    })
    assert.deepEqual(output(result), { data: [] })
  }
})

test('config missing flag values fail before any HTTP request', t => {
  const invalid = [
    { args: ['get_chat_list', '--api-key'], flag: 'api-key' },
    { args: ['get_chat_list', '--profile'], flag: 'profile' },
    { args: ['create_chat', 'fixture prompt', '--privacy'], flag: 'privacy' },
    { args: ['get_file_list', chatId, '--version'], flag: 'version' }
  ]
  for (const { args, flag } of invalid) {
    const result = runCli(t, args)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, new RegExp(flag, 'i'))
  }
})

test('v1 test summary uses a suitable second chat and suppresses fixture details', t => {
  const first = { id: 'empty_fixture', name: 'Synthetic first title' }
  const second = { id: chatId, name: 'Synthetic second title' }
  const emptyVersions = { path: `/v1/chats/${first.id}/versions`, response: { data: [] } }
  const completedVersions = { path: versionPath, response: { data: [completed] } }
  const file = { name: 'package.json', content: '{"name":"synthetic-fixture"}' }
  const versionDetails = {
    path: `${versionPath}/${versionId}?includeDefaultFiles=true`,
    response: { id: versionId, files: [file] }
  }
  const fileLookup = [completedVersions, versionDetails]
  const result = runCli(t, ['--summary'], {
    entry: path.join(__dirname, 'v0.test.js'),
    profiles: { team: { key: profileKey } }, activeProfile: 'team', env: { V0_API_KEY: undefined },
    requests: [
      { path: '/v1/chats?limit=5&offset=0', key: profileKey, response: { data: [first, second] } },
      emptyVersions, ...fileLookup, // Find a suitable chat.
      ...fileLookup, ...fileLookup, ...fileLookup,
      { path: `/v1/chats/${first.id}`, response: first },
      emptyVersions, ...fileLookup,
      { path: '/v1/chats?limit=1&offset=0', response: { data: [first] } },
      { path: '/v1/chats?limit=50&offset=0', response: { data: [first, second] } }
    ]
  })
  assert.deepEqual(output(result), { total: 8, passed: 8, failed: 0, skipped: 0 })
})

test('v1 write test summary keeps progress text out of JSON stdout', t => {
  const firstVersion = { data: [completed] }
  const nextVersion = { id: 'next_fixture', status: 'completed' }
  const response = { id: versionId, files: files.slice(0, 1) }
  const result = runCli(t, ['--summary', '--write'], {
    entry: path.join(__dirname, 'v0.test.js'),
    requests: [
      { path: '/v1/chats?limit=5&offset=0', response: { data: [] } },
      { path: '/v1/chats?limit=1&offset=0', response: { data: [] } },
      { path: '/v1/chats', method: 'POST', response: { id: chatId },
        body: { message: 'Create a simple React button component with primary and secondary variants. Use Tailwind CSS.' } },
      { path: versionPath, response: firstVersion },
      { path: `${versionPath}/${versionId}?includeDefaultFiles=true`, response },
      { path: versionPath, response: firstVersion },
      { path: `/v1/chats/${chatId}/messages`, method: 'POST', response: { id: 'message_fixture' },
        body: { message: 'Add a loading state with a spinner to the button' } },
      { path: versionPath, response: { data: [nextVersion] } },
      { path: `${versionPath}/${nextVersion.id}?includeDefaultFiles=true`, response: { ...response, id: nextVersion.id } }
    ]
  })
  assert.deepEqual(output(result), { total: 10, passed: 3, failed: 0, skipped: 7 })
})

const v2Args = ['--api-version', 'v2']
const v2ChatPath = `/v2/chats/${chatId}`

test('v2 read encodes an opaque chat cursor and preserves the next page cursor', t => {
  const response = { chats: [{ id: chatId, title: 'Fixture title' }], cursor: 'next+/=' }
  const result = runCli(t, ['get_chat_list', '2', '--cursor', 'token+/= &', ...v2Args], {
    requests: [{ path: '/v2/chats?limit=2&cursor=token%2B%2F%3D+%26', key: syntheticKey, response }]
  })
  assert.deepEqual(output(result), response)
})

test('v2 read encodes the chat ID and returns chat details', t => {
  const response = { id: 'chat/segment', title: 'Fixture title', privacy: 'private' }
  const result = runCli(t, [...v2Args, 'get_chat_details', response.id], {
    requests: [{ path: '/v2/chats/chat%2Fsegment', response }]
  })
  assert.deepEqual(output(result), response)
})

const v2Files = [
  { path: 'app/page.tsx', content: '텍스트\n', encoding: 'utf8' },
  { path: 'assets/icon.png', content: 'AP+A', encoding: 'base64' },
  { path: 'app/other/page.tsx', content: 'different path', encoding: 'utf8' }
]

test('v2 read lists file metadata without including source', t => {
  const result = runCli(t, [...v2Args, 'get_file_list', chatId], {
    requests: [{ path: `${v2ChatPath}/files`, response: { files: v2Files } }]
  })
  assert.deepEqual(output(result), { files: [
    { name: 'app/page.tsx', lang: 'typescript', encoding: 'utf8' },
    { name: 'assets/icon.png', lang: 'text', encoding: 'base64' },
    { name: 'app/other/page.tsx', lang: 'typescript', encoding: 'utf8' }
  ] })
})

test('v2 read matches exact source paths and preserves UTF-8 and Base64 bytes', t => {
  const result = runCli(t, [...v2Args, 'get_file_content', chatId, 'app/page.tsx', 'assets/icon.png'], {
    requests: [{ path: `${v2ChatPath}/files`, response: { files: v2Files } }]
  })
  assert.deepEqual(output(result), { files: [
    { name: 'app/page.tsx', lang: 'typescript', encoding: 'utf8', source: '텍스트\n' },
    { name: 'assets/icon.png', lang: 'text', encoding: 'base64', source: 'AP+A' }
  ] })
})

test('v2 read reports each missing source path, including when all requested paths are absent', t => {
  const options = { requests: [{ path: `${v2ChatPath}/files`, response: { files: v2Files } }] }
  const allMissing = runCli(t, [...v2Args, 'get_file_content', chatId, 'app/page.ts'], options)
  assert.deepEqual(output(allMissing), { files: [], missing: ['app/page.ts'] })
  const mixed = runCli(t, [...v2Args, 'get_file_content', chatId, 'app/page.ts', 'assets/icon.png'], options)
  assert.deepEqual(output(mixed), {
    files: [{ name: 'assets/icon.png', lang: 'text', encoding: 'base64', source: 'AP+A' }],
    missing: ['app/page.ts']
  })
})

test('v2 read paginates message history and returns an individual encoded message', t => {
  const message = { id: 'message/fixture', chatId, role: 'assistant', content: 'Fixture message' }
  const page = { messages: [message], cursor: null }
  const list = runCli(t, [...v2Args, 'get_message_list', chatId, '4', '--cursor', 'msg+/='], {
    requests: [{ path: `${v2ChatPath}/messages?limit=4&cursor=msg%2B%2F%3D`, response: page }]
  })
  assert.deepEqual(output(list), page)
  const detail = runCli(t, ['get_message', chatId, message.id, ...v2Args], {
    requests: [{ path: `${v2ChatPath}/messages/message%2Ffixture`, response: message }]
  })
  assert.deepEqual(output(detail), message)
})

test('v2 read searches titles case-insensitively across pages until the cursor is null', t => {
  const query = 'FiXtUrE'
  const result = runCli(t, [...v2Args, 'search_chats', query], {
    requests: [
      { path: '/v2/chats?limit=50', response: { chats: [
        { id: 'first', title: 'First fixture title' }, { id: 'ignored', title: 'Unrelated title' }
      ], cursor: 'page/2' } },
      { path: '/v2/chats?limit=50&cursor=page%2F2', response: { chats: [
        { id: 'last', title: 'Last fixture title' }
      ], cursor: null } }
    ]
  })
  assert.deepEqual(output(result), { query, results: [
    { chatId: 'first', name: 'First fixture title', matchType: 'name' },
    { chatId: 'last', name: 'Last fixture title', matchType: 'name' }
  ] })
})

test('v2 read stops a title search at a repeated cursor', t => {
  const response = { chats: [], cursor: 'same' }
  const result = runCli(t, [...v2Args, 'search_chats', 'fixture'], {
    requests: [
      { path: '/v2/chats?limit=50', response },
      { path: '/v2/chats?limit=50&cursor=same', response }
    ]
  })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /repeated chat cursor/)
})

test('v2 read rejects invalid and version-specific arguments before requesting data', t => {
  const invalid = [
    { args: ['get_version_list', chatId, ...v2Args], message: /v1 only/ },
    { args: [...v2Args, 'get_file_list', chatId, '--version', versionId], message: /v1 only/ },
    { args: [...v2Args, 'get_file_content', chatId, '--version', versionId], message: /v1 only/ },
    { args: [...v2Args, 'search_chats', 'fixture', '-f'], message: /v1 only/ },
    { args: [...v2Args, 'get_chat_list', '2', '50'], message: /--cursor/ },
    { args: [...v2Args, 'get_chat_list', '101'], message: /limit/ },
    { args: [...v2Args, 'get_chat_list', '--cursor'], message: /--cursor/ },
    { args: ['get_chat_list', '2', '--cursor', 'next'], message: /requires --api-version v2/ },
    { args: ['get_message_list', chatId], message: /requires --api-version v2/ },
    { args: [...v2Args, 'get_message', chatId], message: /messageId/ },
    { args: ['--api-version', 'v3', 'get_chat_list'], message: /v1 or v2/ }
  ]
  for (const { args, message } of invalid) {
    const result = runCli(t, args)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, message)
  }
})

test('v2 file listing rejects an extra positional argument', t => {
  const result = runCli(t, [...v2Args, 'get_file_list', chatId, 'app/page.tsx'])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Usage: get_file_list <chatId>/)
})

test('v2 read propagates no-files HTTP 404 without claiming an empty project', t => {
  const result = runCli(t, [...v2Args, 'get_file_list', chatId], {
    requests: [{ path: `${v2ChatPath}/files`, status: 404, response: { message: 'Fixture project has no files' } }]
  })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /HTTP 404: Fixture project has no files/)
})

const generated = { name: 'app/page.tsx', lang: 'typescript', encoding: 'utf8', source: '텍스트\n' }
const v2FileRequest = { path: `${v2ChatPath}/files`, response: { files: v2Files.slice(0, 1) } }
const v2CreateArgs = [...v2Args, 'create_chat', 'Fixture create', '--privacy', 'private']
const v2CreateRequest = {
  path: '/v2/chats', method: 'POST', key: syntheticKey,
  body: { message: 'Fixture create', privacy: 'private' }, response: { chat: { id: chatId }, usage: null }
}
const v2MessageId = 'msg_fixture'
const v2MessagePath = `${v2ChatPath}/messages/${v2MessageId}`
const v2SendArgs = [...v2Args, 'send_message', chatId, 'Fixture follow-up']
function v2Message(filesStatus) {
  return { id: v2MessageId, chatId, role: 'assistant', finishReason: 'stop', filesStatus }
}

function initialMessages(filesStatus) {
  return {
    path: `${v2ChatPath}/messages?limit=2`,
    response: { messages: [{ role: 'user' }, v2Message(filesStatus)] }
  }
}

function v2SendRequest(filesStatus) {
  return {
    path: `${v2ChatPath}/messages`, method: 'POST', key: syntheticKey,
    body: { message: 'Fixture follow-up' }, response: v2Message(filesStatus)
  }
}

test('v2 write create sends message and privacy, then returns chat ID and files', t => {
  const result = runCli(t, v2CreateArgs, { requests: [
    v2CreateRequest, initialMessages('pending'),
    { path: v2MessagePath, response: v2Message('ready') },
    v2FileRequest
  ] })
  assert.deepEqual(output(result), { chatId, files: [generated] })
})

test('v2 create reports the accepted chat without reading files if the initial save fails', t => {
  const result = runCli(t, v2CreateArgs, { requests: [v2CreateRequest, initialMessages('failed')] })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, new RegExp(`accepted the write for chat ${chatId}.*did not save its files`))
})

test('v2 create preserves privacy option words in a prompt when privacy is set separately', t => {
  const words = ['Document', '--privacy', 'public', 'usage']
  const args = [...v2Args, 'create_chat', '--privacy', 'private', ...words]
  const request = { ...v2CreateRequest, body: { message: words.join(' '), privacy: 'private' } }
  const result = runCli(t, args, { requests: [request, initialMessages('ready'), v2FileRequest] })
  assert.deepEqual(output(result), { chatId, files: [generated] })
})

test('v2 write create reports its chat ID if the accepted write is followed by files HTTP 404', t => {
  const result = runCli(t, v2CreateArgs, { requests: [
    v2CreateRequest, initialMessages('ready'), { path: `${v2ChatPath}/files`, status: 404, response: { message: 'No saved files' } }
  ] })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, new RegExp(`accepted the write for chat ${chatId}.*HTTP 404.*No saved files`))
})

test('v2 write follows pending message files until ready before reading the project', t => {
  const result = runCli(t, v2SendArgs, { requests: [
    v2SendRequest('pending'),
    { path: v2MessagePath, response: v2Message('pending') },
    { path: v2MessagePath, response: v2Message('ready') },
    v2FileRequest
  ] })
  assert.deepEqual(output(result), { chatId, messageId: v2MessageId, files: [generated] })
})

test('v2 write reads files immediately when the synchronous message is ready', t => {
  const result = runCli(t, v2SendArgs, { requests: [v2SendRequest('ready'), v2FileRequest] })
  assert.deepEqual(output(result), { chatId, messageId: v2MessageId, files: [generated] })
})

test('v2 write reports both IDs and skips reading old files after a save failure', t => {
  const result = runCli(t, v2SendArgs, { requests: [v2SendRequest('failed')] })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, new RegExp(`chat ${chatId}, message ${v2MessageId}.*did not save its files`))
})

test('v2 write includes both IDs when the file-save poll times out', t => {
  const result = runCli(t, v2SendArgs, { expiredTimeout: true, requests: [v2SendRequest('pending')] })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, new RegExp(`chat ${chatId}, message ${v2MessageId}.*Timed out`))
})

test('v2 write reports a rejected POST without requesting files or claiming the write was accepted', t => {
  const rejected = { status: 422, response: { message: 'Fixture write rejected' } }
  for (const [args, request] of [[v2CreateArgs, v2CreateRequest], [v2SendArgs, v2SendRequest('ready')]]) {
    const result = runCli(t, args, { requests: [{ ...request, ...rejected }] })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /HTTP 422: Fixture write rejected/)
    assert.doesNotMatch(result.stderr, /accepted the write/)
  }
})

const projectDir = 'fixture-project'

test('v2 transfer imports an explicit runnable project with text and binary files', t => {
  const manifest = '{"name":"fixture","private":true,"scripts":{"start":"node src/index.js"}}\n'
  const source = '\uFEFFconsole.log("안녕")\n'
  const binary = Buffer.from([0, 255, 128])
  const result = runCli(t, [
    ...v2Args, 'create_chat_from_files', projectDir, 'package.json', 'src/index.js', 'assets/icon.png',
    '--privacy', 'private'
  ], {
    prepare(dir) {
      const project = path.join(dir, projectDir)
      for (const subdir of ['src', 'assets', 'node_modules']) {
        fs.mkdirSync(path.join(project, subdir), { recursive: true })
      }
      fs.writeFileSync(path.join(project, 'package.json'), manifest)
      fs.writeFileSync(path.join(project, 'src', 'index.js'), source)
      fs.writeFileSync(path.join(project, 'assets', 'icon.png'), binary)
      fs.writeFileSync(path.join(project, '.env'), 'SYNTHETIC_SECRET=keep-local\n')
      fs.writeFileSync(path.join(project, 'node_modules', 'unselected.js'), 'throw Error("keep local")\n')
      const started = spawnSync(process.execPath, ['src/index.js'], { cwd: project, encoding: 'utf8' })
      assert.ifError(started.error)
      assert.equal(started.status, 0, started.stderr)
      assert.equal(started.stdout, '안녕\n')
    },
    requests: [{
      path: '/v2/chats/from-files', method: 'POST', key: syntheticKey,
      body: { privacy: 'private', files: [
        { name: 'package.json', content: manifest, encoding: 'utf8' },
        { name: 'src/index.js', content: source, encoding: 'utf8' },
        { name: 'assets/icon.png', content: 'AP+A', encoding: 'base64' }
      ] },
      response: { chat: { id: chatId } }
    }]
  })
  assert.deepEqual(output(result), { chatId })
})

test('v2 transfer refuses imports outside the project by relative path or directory symlink', t => {
  for (const input of ['../outside/fixture.txt', 'linked/fixture.txt']) {
    const result = runCli(t, [...v2Args, 'create_chat_from_files', projectDir, input], {
      prepare(dir) {
        const project = path.join(dir, projectDir)
        const outside = path.join(dir, 'outside')
        fs.mkdirSync(project)
        fs.mkdirSync(outside)
        fs.writeFileSync(path.join(outside, 'fixture.txt'), 'an unselected synthetic file\n')
        if (input.startsWith('linked/')) fs.symlinkSync(outside, path.join(project, 'linked'), 'junction')
      }
    })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /inside the project directory/)
  }
})

test('v2 transfer rejects 101 paths without making a request', t => {
  const inputs = Array.from({ length: 101 }, (_, index) => `file-${index}.txt`)
  const result = runCli(t, [...v2Args, 'create_chat_from_files', projectDir, ...inputs])
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /1 to 100 files/)
})

// A ZIP_STORED archive with one package.json entry, generated by Python's zipfile.
const zipBytes = Buffer.from(
  'UEsDBBQAAAAAAAAAIQDkRUAgIgAAACIAAAAMAAAAcGFja2FnZS5qc29ueyJuYW1lIjoiZml4dHVyZSIsInByaXZhdGUiOnRydWV9ClBLAQIUAxQAAAAAAAAAIQDkRUAgIgAAACIAAAAMAAAAAAAAAAAAAACAAQAAAABwYWNrYWdlLmpzb25QSwUGAAAAAAEAAQA6AAAATAAAAAAA',
  'base64'
)
// Python's zipfile with ZIP64_LIMIT set to 1.
const zip64Bytes = Buffer.from(
  'UEsDBC0AAAAAAAAAIQAhZXOM//////////8FABQAYS50eHQBABAAAwAAAAAAAAADAAAAAAAAAGZvb1BLAQItAy0AAAAAAAAAIQAhZXOM//////////8FABQAAAAAAAAAAACAAQAAAABhLnR4dAEAEAADAAAAAAAAAAMAAAAAAAAAUEsGBiwAAAAAAAAALQAtAAAAAAAAAAAAAQAAAAAAAAABAAAAAAAAAEcAAAAAAAAAOgAAAAAAAABQSwYHAAAAAIEAAAAAAAAAAQAAAFBLBQYAAAAAAQABAEcAAAA6AAAAAAA=',
  'base64'
)
const zipRequestPath = `${v2ChatPath}/files/download`
const zipOutputPath = 'fixture.zip'
const zipArgs = [...v2Args, 'download_chat_files', chatId, zipOutputPath]

test('v2 transfer saves the binary ZIP byte for byte and reports its path', t => {
  for (const archive of [zipBytes, zip64Bytes]) {
    const result = runCli(t, zipArgs, { requests: [{
      path: zipRequestPath, key: syntheticKey,
      responseBase64: archive.toString('base64'), responseHeaders: { 'Content-Type': 'application/zip' }
    }] })
    assert.deepEqual(output(result), { chatId, path: zipOutputPath, bytes: archive.length })
    assert.deepEqual(fs.readFileSync(path.join(result.dir, zipOutputPath)), archive)
  }
})

test('v2 transfer rejects JSON and ZIPs with missing archive data', t => {
  const footer = zipBytes.length - 22
  const directory = zipBytes.readUInt32LE(footer + 16)
  const withoutDirectory = Buffer.concat([zipBytes.subarray(0, directory), zipBytes.subarray(footer)])
  for (const response of [
    { response: { message: 'Unexpected JSON' } },
    { responseBase64: 'UEsDBA==', responseHeaders: { 'Content-Type': 'application/zip' } },
    { responseBase64: withoutDirectory.toString('base64'), responseHeaders: { 'Content-Type': 'application/zip' } }
  ]) {
    const result = runCli(t, zipArgs, { requests: [{ path: zipRequestPath, ...response }] })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /did not return a ZIP archive/)
    assert.equal(fs.existsSync(path.join(result.dir, zipOutputPath)), false)
    assert.equal(fs.readdirSync(result.dir).some(name => name.startsWith('.v0-download-')), false)
  }
})

test('v2 transfer makes no partial ZIP or staging directory on provider HTTP 404', t => {
  const result = runCli(t, zipArgs, { requests: [{
    path: zipRequestPath, status: 404, response: { message: 'Fixture chat has no files' }
  }] })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /HTTP 404: Fixture chat has no files/)
  assert.equal(fs.existsSync(path.join(result.dir, zipOutputPath)), false)
  assert.equal(fs.readdirSync(result.dir).some(name => name.startsWith('.v0-download-')), false)
})

test('v2 transfer rejects an existing ZIP output before HTTP and preserves its contents', t => {
  const prior = 'existing local output\n'
  const result = runCli(t, zipArgs, {
    prepare(dir) { fs.writeFileSync(path.join(dir, zipOutputPath), prior) }
  })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /Output already exists/)
  assert.equal(fs.readFileSync(path.join(result.dir, zipOutputPath), 'utf8'), prior)
})

test('config diagnoses empty on-disk configuration and rejects inherited profile names', t => {
  const empty = { prepare: dir => fs.writeFileSync(path.join(dir, 'config.json'), '{}') }
  const shown = output(runCli(t, ['config', 'show'], empty))
  assert.equal(shown.config.activeProfile, 'default')
  assert.deepEqual(shown.config.profiles, {})
  const missing = runCli(t, ['get_chat_list', '--profile', 'constructor'], empty)
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Profile "constructor" not found/)
})

test('v2 read keeps HTTP status when the server returns a null error body', t => {
  const result = runCli(t, ['get_file_list', chatId, '--api-version', 'v2'], {
    requests: [{ path: `/v2/chats/${chatId}/files`, status: 404, response: null }]
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /HTTP 404/)
})

test('v1 does not send requests with conflicting write flags', t => {
  for (const flags of [
    ['--api-version', 'v1', '--api-version', 'v2'],
    ['--privacy', 'public', '--privacy', 'private']
  ]) {
    const result = runCli(t, ['create_chat', 'fixture prompt', ...flags])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /can only be supplied once/)
  }
})
