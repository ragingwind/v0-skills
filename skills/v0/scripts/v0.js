#!/usr/bin/env node

const os = require('os')
const path = require('path')
const fs = require('fs')
const { TextDecoder } = require('node:util')
const { createV2Client } = require('./v0-v2.js')

const BASE_URL = 'https://api.v0.dev/v1'

// ─── Config ───────────────────────────────────────────────────────────────────

function getConfigDir() {
  if (process.env.V0_CONFIG_DIR) return process.env.V0_CONFIG_DIR
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'v0')
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'v0')
}

function getConfigPath() {
  return path.join(getConfigDir(), 'config.json')
}

function readConfig() {
  let config
  try {
    config = JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'))
  } catch {
    config = {}
  }
  const profiles = Object.create(null)
  for (const [name, profile] of Object.entries(config?.profiles ?? {})) {
    if (typeof profile?.key === 'string') profiles[name] = profile
  }
  return {
    ...config,
    activeProfile: typeof config?.activeProfile === 'string' ? config.activeProfile : 'default',
    profiles
  }
}

function writeConfig(config) {
  const dir = getConfigDir()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2) + '\n')
}

function maskKey(key) {
  if (key.startsWith('env://')) return key
  if (key.length <= 8) return '****'
  return key.slice(0, 4) + '****' + key.slice(-4)
}

function resolveKey(key) {
  if (key.startsWith('env://')) {
    const envVar = key.slice(6)
    return process.env[envVar]
  }
  return key
}

let cliKeyOptions
let resolvedCliKey

function getApiKey() {
  if (cliKeyOptions) return resolvedCliKey ??= resolveApiKey(cliKeyOptions)
  return resolveApiKey()
}

/**
 * Resolve API key with multi-tier priority:
 * 1. options.apiKey (--api-key flag)
 * 2. options.profile → config profile → resolveKey()
 * 3. process.env.V0_API_KEY
 * 4. config activeProfile → resolveKey()
 */
function resolveCredential(options, config = readConfig()) {
  if (options.apiKey) return { key: options.apiKey, source: '--api-key' }
  if (options.profile) {
    const profile = config.profiles[options.profile]
    if (!profile) throw new Error(`Profile "${options.profile}" not found`)
    const key = resolveKey(profile.key)
    if (!key) throw new Error(`Profile "${options.profile}" key could not be resolved`)
    return { key, source: '--profile', profile: options.profile }
  }

  if (process.env.V0_API_KEY) return { key: process.env.V0_API_KEY, source: 'V0_API_KEY' }

  if (config.activeProfile && config.profiles[config.activeProfile]) {
    const key = resolveKey(config.profiles[config.activeProfile].key)
    if (key) return { key, source: 'active profile', profile: config.activeProfile }
  }
}

function resolveApiKey(options = {}) {
  const credential = resolveCredential(options)
  if (credential) return credential.key
  throw new Error('No API key found. Set V0_API_KEY or configure a profile: node scripts/v0.js config profile set <name> --key <value>')
}

// ─── API Functions ────────────────────────────────────────────────────────────

/**
 * List v0 chats with pagination
 * @param {object} options - { limit?: string, offset?: string }
 * @returns {Promise<{ data: Array<{ id, name, createdAt }> }>}
 */
async function getChatList(options = {}) {
  const params = new URLSearchParams({
    limit: options.limit || '10',
    offset: options.offset || '0'
  })

  const response = await fetch(`${BASE_URL}/chats?${params}`, {
    headers: { 'Authorization': `Bearer ${getApiKey()}` }
  })

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`)
  }

  return response.json()
}

/**
 * List source files from a chat's latest valid version
 * @param {string} chatId
 * @returns {Promise<{ versionId: string, fallback: boolean, files: Array<{ name, lang }> }>}
 */
async function getFileList(chatId, options = {}) {
  let version, fallback
  if (options.versionId) {
    version = await getVersionDetails(chatId, options.versionId, { includeDefaultFiles: true })
    fallback = false
  } else {
    ({ version, fallback } = await findValidVersion(chatId, { includeDefaultFiles: true }))
  }
  const files = version.files || []
  const validFiles = files.filter(f => isValidContent(f.content))

  return {
    versionId: version.id,
    fallback,
    filtered: files.length - validFiles.length,
    files: validFiles.map(f => ({
      name: f.name,
      lang: detectLang(f.name)
    }))
  }
}

/**
 * Get file contents from a chat, optionally filtered by file names
 * @param {string} chatId
 * @param {object} options - { files?: string[] }
 * @returns {Promise<{ versionId: string, fallback: boolean, files: Array<{ name, lang, source }> }>}
 */
async function getFileContent(chatId, options = {}) {
  let version, fallback
  if (options.versionId) {
    version = await getVersionDetails(chatId, options.versionId, { includeDefaultFiles: true })
    fallback = false
  } else {
    ({ version, fallback } = await findValidVersion(chatId, { includeDefaultFiles: true }))
  }
  let files = version.files || []
  files = files.filter(f => isValidContent(f.content))
  const totalBeforeNameFilter = files.length
  const filteredCount = (version.files || []).length - totalBeforeNameFilter

  if (options.files && options.files.length > 0) {
    files = files.filter(f => options.files.includes(f.name))
  }

  return {
    versionId: version.id,
    fallback,
    filtered: filteredCount,
    files: files.map(f => ({
      name: f.name,
      lang: detectLang(f.name),
      source: f.content
    }))
  }
}

/**
 * Search chats by name, optionally also by file names
 * @param {string} query
 * @param {object} options - { searchFiles?: boolean }
 * @returns {Promise<{ query, results: Array<{ chatId, name, matchType, files? }> }>}
 */
async function searchChats(query, options = {}) {
  const allChats = []
  let offset = 0
  const pageSize = 50

  while (true) {
    const result = await getChatList({ limit: String(pageSize), offset: String(offset) })
    const chats = result.data || []
    if (chats.length === 0) break
    allChats.push(...chats)
    if (chats.length < pageSize) break
    offset += pageSize
  }

  const queryLower = query.toLowerCase()
  const results = []

  for (const chat of allChats) {
    const nameMatch = (chat.name || chat.id || '').toLowerCase().includes(queryLower)

    if (nameMatch) {
      const entry = { chatId: chat.id, name: chat.name || chat.id, matchType: 'name' }
      if (options.searchFiles) {
        try {
          const fileList = await getFileList(chat.id)
          entry.files = fileList.files.map(f => f.name)
        } catch (_) {
          entry.files = []
        }
      }
      results.push(entry)
      continue
    }

    if (options.searchFiles) {
      try {
        const fileList = await getFileList(chat.id)
        const matchingFiles = fileList.files.filter(f =>
          f.name.toLowerCase().includes(queryLower)
        )
        if (matchingFiles.length > 0) {
          results.push({
            chatId: chat.id,
            name: chat.name || chat.id,
            matchType: 'file',
            files: matchingFiles.map(f => f.name)
          })
        }
      } catch (_) {
        // Skip chats with no valid versions
      }
    }
  }

  return { query, results }
}

/**
 * Create a new v0 chat, wait for generation, return files
 * @param {string} prompt
 * @param {object} options - { privacy?: 'public'|'private' }
 * @returns {Promise<object>} - POST response (chatId etc)
 */
async function createChat(prompt, options = {}) {
  const body = { message: prompt }
  if (options.privacy) body.chatPrivacy = options.privacy

  const response = await fetch(`${BASE_URL}/chats`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${getApiKey()}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(`API error: ${response.status} - ${text}`)
  }

  return response.json()
}

/**
 * Send a follow-up message to an existing chat
 * @param {string} chatId
 * @param {string} message
 * @returns {Promise<object>}
 */
async function sendMessage(chatId, message) {
  const response = await fetch(`${BASE_URL}/chats/${chatId}/messages`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${getApiKey()}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ message })
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(`API error: ${response.status} - ${text}`)
  }

  return response.json()
}

// ─── Internal API Helpers ─────────────────────────────────────────────────────

async function getChatDetails(chatId) {
  const response = await fetch(`${BASE_URL}/chats/${chatId}`, {
    headers: { 'Authorization': `Bearer ${getApiKey()}` }
  })

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`)
  }

  return response.json()
}

async function getVersionList(chatId) {
  const response = await fetch(`${BASE_URL}/chats/${chatId}/versions`, {
    headers: { 'Authorization': `Bearer ${getApiKey()}` }
  })

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`)
  }

  return response.json()
}

async function getVersionDetails(chatId, versionId, { includeDefaultFiles = false } = {}) {
  const params = includeDefaultFiles ? '?includeDefaultFiles=true' : ''
  const response = await fetch(`${BASE_URL}/chats/${chatId}/versions/${versionId}${params}`, {
    headers: { 'Authorization': `Bearer ${getApiKey()}` }
  })

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`)
  }

  return response.json()
}

async function pollUntilComplete(chatId, timeoutMs = 120000, intervalMs = 3000) {
  const start = Date.now()

  while (Date.now() - start < timeoutMs) {
    const result = await getVersionList(chatId)
    const versions = result.data || []

    if (versions.length > 0) {
      const latest = versions[0]
      if (latest.status === 'completed') {
        return getVersionDetails(chatId, latest.id, { includeDefaultFiles: true })
      }
      if (latest.status === 'error' || latest.status === 'failed') {
        throw new Error(`Generation failed with status: ${latest.status}`)
      }
    }

    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }

  throw new Error(`Polling timed out after ${timeoutMs}ms`)
}

async function waitForNewVersion(chatId, prevVersionId, timeoutMs = 120000) {
  const start = Date.now()
  const intervalMs = 3000

  while (Date.now() - start < timeoutMs) {
    const result = await getVersionList(chatId)
    const versions = result.data || []

    if (versions.length > 0 && versions[0].id !== prevVersionId) {
      const latest = versions[0]
      if (latest.status === 'completed') {
        return getVersionDetails(chatId, latest.id, { includeDefaultFiles: true })
      }
      if (latest.status === 'error' || latest.status === 'failed') {
        throw new Error(`Generation failed with status: ${latest.status}`)
      }
    }

    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }

  throw new Error(`Waiting for new version timed out after ${timeoutMs}ms`)
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function detectLang(name) {
  if (name.endsWith('.tsx') || name.endsWith('.ts')) return 'typescript'
  if (name.endsWith('.jsx') || name.endsWith('.js')) return 'javascript'
  if (name.endsWith('.css')) return 'css'
  if (name.endsWith('.json')) return 'json'
  return 'text'
}

function isValidContent(content) {
  if (!content) return false
  const trimmed = content.trim()
  return trimmed !== '' && trimmed !== 'GENERATING'
}

function hasValidFiles(files) {
  if (!files || files.length === 0) return false
  return files.some(f => isValidContent(f.content))
}

async function findValidVersion(chatId, { includeDefaultFiles = false } = {}) {
  const result = await getVersionList(chatId)
  const versions = result.data || []
  if (versions.length === 0) {
    throw new Error(`Chat ${chatId} has no versions`)
  }
  const skipped = []
  for (const v of versions) {
    if (v.status !== 'completed') {
      skipped.push({ id: v.id, reason: `status=${v.status}` })
      continue
    }
    const details = await getVersionDetails(chatId, v.id, { includeDefaultFiles })
    if (hasValidFiles(details.files)) {
      return { version: details, fallback: v.id !== versions[0]?.id }
    }
    skipped.push({ id: v.id, reason: 'no valid files' })
  }
  const summary = skipped.map(s => `  ${s.id}: ${s.reason}`).join('\n')
  throw new Error(
    `No version with valid files for chat ${chatId}.\n` +
    `Checked ${versions.length} version(s):\n${summary}\n` +
    `Tip: Use "get_version_list ${chatId}" to inspect versions.`
  )
}

/**
 * Format a version response into agent-friendly JSON
 */
function formatVersionResult(chatId, version) {
  const files = version.files || []
  return {
    chatId,
    versionId: version.id,
    demoUrl: version.demoUrl || null,
    files: files.map(f => ({
      name: f.name,
      lang: detectLang(f.name),
      source: f.content
    }))
  }
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

const globalOptions = ['--api-key', '--profile', '--api-version']

function optionValue(args, index) {
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${args[index]} requires a value`)
  return value
}

function takeOption(args, option) {
  const index = args.indexOf(option)
  if (index === -1) return
  if (args.includes(option, index + 1)) throw new Error(`${option} can only be supplied once`)
  const value = optionValue(args, index)
  args.splice(index, 2)
  return value
}

function splitTextCommand(argv) {
  let commandIndex = 0
  while (globalOptions.includes(argv[commandIndex])) {
    optionValue(argv, commandIndex)
    commandIndex += 2
  }
  const command = argv[commandIndex]
  if (!['create_chat', 'send_message', 'search_chats'].includes(command)) return

  const flags = command === 'search_chats' ? ['-f', '--files'] : []
  const valued = command === 'create_chat' ? [...globalOptions, '--privacy'] : globalOptions
  const options = argv.slice(0, commandIndex)
  const raw = argv.slice(commandIndex + 1)
  const separator = raw.indexOf('--')
  const args = separator < 0 ? raw : raw.slice(0, separator)
  const literal = separator < 0 ? [] : raw.slice(separator + 1)
  const positionals = []

  let start = 0
  while (start < args.length) {
    const arg = args[start]
    if (valued.includes(arg)) {
      options.push(arg, optionValue(args, start))
      start += 2
    } else if (flags.includes(arg)) {
      options.push(arg)
      start += 1
    } else if (command === 'send_message' && !positionals.length) {
      positionals.push(arg)
      start += 1
    } else {
      break
    }
  }

  let end = args.length
  while (end > start) {
    const last = args[end - 1]
    if (valued.includes(last)) throw new Error(`${last} requires a value`)
    if (flags.includes(last)) {
      end -= 1
    } else if (end - start >= 2 && valued.includes(args[end - 2])) {
      optionValue(args, end - 2)
      end -= 2
    } else {
      break
    }
  }
  options.push(...args.slice(end))
  return { command, options, args: [...positionals, ...args.slice(start, end), ...literal] }
}

function takePrivacy(args) {
  const privacy = takeOption(args, '--privacy')
  if (privacy && !['public', 'private', 'team', 'team-edit', 'unlisted'].includes(privacy)) {
    throw new Error('--privacy must be public, private, team, team-edit, or unlisted')
  }
  return privacy
}

function formatV2File({ path: name, content, encoding }) {
  return { name, lang: detectLang(name), source: content, encoding }
}

function selectV2Files(files, requested) {
  if (!requested.length) return { files: files.map(formatV2File) }
  const paths = new Set(files.map(file => file.path))
  const missing = [...new Set(requested)].filter(name => !paths.has(name))
  const selected = files.filter(file => requested.includes(file.path)).map(formatV2File)
  return missing.length ? { files: selected, missing } : { files: selected }
}

async function getV1WriteResult(chatId, fetchVersion) {
  try {
    return formatVersionResult(chatId, await fetchVersion())
  } catch (error) {
    throw new Error(`v0 accepted the write for chat ${chatId}, but the updated files could not be retrieved: ${error.message}`)
  }
}

async function getV2WriteResult(v2, chatId, message) {
  const messageId = message?.id
  try {
    if (!message) {
      // Create returns only chat metadata. The initial reply can still be saving files.
      const { messages } = await v2.listMessages(chatId, { limit: '2' })
      message = messages.find(entry => entry.role === 'assistant')
    }
    if (!message?.id) throw new Error('v0 did not return a message ID')
    await v2.waitForFiles(chatId, message)
    const { files } = await v2.getFiles(chatId)
    return { chatId, messageId, files: files.map(formatV2File) }
  } catch (error) {
    const identifier = messageId ? `chat ${chatId}, message ${messageId}` : `chat ${chatId}`
    throw new Error(`v0 accepted the write for ${identifier}, but the updated files could not be retrieved: ${error.message}`)
  }
}

function projectRelativePath(root, filePath) {
  const relative = path.relative(root, filePath)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Each import file must be inside the project directory')
  }
  return relative
}

function readProjectFiles(directory, inputs) {
  const root = fs.realpathSync(directory)
  if (!fs.statSync(root).isDirectory()) throw new Error('The project path must be a directory')
  const selected = new Set()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  return inputs.map(input => {
    if (path.isAbsolute(input)) throw new Error('Import files must use project-relative paths')
    const source = path.resolve(root, input)
    const name = projectRelativePath(root, source).split(path.sep).join('/')
    const actual = fs.realpathSync(source)
    projectRelativePath(root, actual)
    if (!fs.statSync(actual).isFile()) throw new Error(`Import path is not a regular file: ${input}`)
    if (selected.has(name)) throw new Error(`Import file listed more than once: ${name}`)
    selected.add(name)
    const bytes = fs.readFileSync(actual)
    try {
      return { name, content: decoder.decode(bytes), encoding: 'utf8' }
    } catch (error) {
      if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error
      return { name, content: bytes.toString('base64'), encoding: 'base64' }
    }
  })
}

function zipDirectoryEndsAt(bytes, offset, size, end, hasEntries) {
  if (offset > end || size !== end - offset) return false
  if (!size) return !hasEntries
  return hasEntries && size >= 46 && bytes.readUInt32LE(offset) === 0x02014b50
}

function hasZipDirectory(bytes, footer) {
  const hasEntries = bytes.readUInt16LE(footer + 10) > 0
  const size = bytes.readUInt32LE(footer + 12)
  const offset = bytes.readUInt32LE(footer + 16)
  if (zipDirectoryEndsAt(bytes, offset, size, footer, hasEntries)) return true

  const locator = footer - 20
  if (locator < 56 || bytes.readUInt32LE(locator) !== 0x07064b50) return false
  const recordOffset = bytes.readBigUInt64LE(locator + 8)
  if (recordOffset > BigInt(locator - 56)) return false
  const record = Number(recordOffset)
  if (bytes.readUInt32LE(record) !== 0x06064b50) return false
  const size64 = bytes.readBigUInt64LE(record + 40)
  const offset64 = bytes.readBigUInt64LE(record + 48)
  if (size64 + offset64 !== recordOffset) return false
  return zipDirectoryEndsAt(bytes, Number(offset64), Number(size64), record, hasEntries)
}

function isZipArchive(bytes) {
  if (bytes.length < 22) return false
  const signature = bytes.readUInt32LE(0)
  if (signature !== 0x04034b50 && signature !== 0x06054b50) return false
  const lastOffset = bytes.length - 22
  const firstOffset = Math.max(0, lastOffset - 65_535)
  for (let offset = lastOffset; offset >= firstOffset; offset--) {
    if (bytes.readUInt32LE(offset) === 0x06054b50
      && bytes.readUInt16LE(offset + 20) === lastOffset - offset
      && hasZipDirectory(bytes, offset)) return true
  }
  return false
}

async function saveChatZip(v2, chatId, destination) {
  const target = path.resolve(destination)
  if (fs.lstatSync(target, { throwIfNoEntry: false })) {
    throw new Error(`Output already exists: ${destination}`)
  }
  const temp = fs.mkdtempSync(path.join(path.dirname(target), '.v0-download-'))
  try {
    const bytes = await v2.downloadFiles(chatId)
    if (!isZipArchive(bytes)) throw new Error('v0 did not return a ZIP archive')
    const staged = path.join(temp, 'archive')
    fs.writeFileSync(staged, bytes)
    fs.linkSync(staged, target)
    return { chatId, path: destination, bytes: bytes.length }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

async function main() {
  try {
    const commandLine = process.argv.slice(2)
    const textCommand = splitTextCommand(commandLine)
    const options = textCommand?.options ?? commandLine
    const globalOpts = {
      apiKey: takeOption(options, '--api-key'),
      profile: takeOption(options, '--profile')
    }
    cliKeyOptions = globalOpts
    const apiVersion = takeOption(options, '--api-version') || 'v1'
    if (!['v1', 'v2'].includes(apiVersion)) throw new Error('--api-version must be v1 or v2')
    const v2 = apiVersion === 'v2' ? createV2Client(getApiKey) : null
    const [command, ...args] = textCommand ? [textCommand.command, ...textCommand.args] : commandLine

    switch (command) {
      case 'get_chat_list': {
        const cursor = takeOption(args, '--cursor')
        const [limit, offset] = args
        if (v2 && offset !== undefined) throw new Error('Use --cursor for v2 chat pagination')
        if (!v2 && cursor !== undefined) throw new Error('--cursor requires --api-version v2')
        const result = v2 ? await v2.listChats({ limit, cursor }) : await getChatList({ limit, offset })
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'get_file_list': {
        const versionId = takeOption(args, '--version')
        const [chatId] = args
        if (!chatId) throw new Error('chatId is required')
        if (v2 && args.length > 1) throw new Error('Usage: get_file_list <chatId>')
        if (v2 && versionId) throw new Error('--version is available with v1 only')
        const result = v2
          ? { files: (await v2.getFiles(chatId)).files.map(({ path: name, encoding }) => ({
              name, lang: detectLang(name), encoding
            })) }
          : await getFileList(chatId, { versionId })
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'get_file_content': {
        const versionId = takeOption(args, '--version')
        const [chatId, ...files] = args
        if (!chatId) throw new Error('chatId is required')
        if (v2 && versionId) throw new Error('--version is available with v1 only')
        const result = v2
          ? selectV2Files((await v2.getFiles(chatId)).files, files)
          : await getFileContent(chatId, { files, versionId })
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'search_chats': {
        const searchFiles = options.includes('--files') || options.includes('-f')
        const query = args.join(' ')
        if (!query) throw new Error('Search query is required')
        if (v2 && searchFiles) throw new Error('Use get_file_list on a specific v2 chat. File-name search across chats is available with v1 only')
        const result = v2 ? await v2.searchChats(query) : await searchChats(query, { searchFiles })
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'create_chat': {
        const privacy = takePrivacy(options)
        const prompt = args.join(' ')
        if (!prompt) throw new Error('Prompt is required')
        if (v2) {
          const result = await v2.createChat(prompt, privacy)
          const chatId = result.chat?.id
          if (!chatId) throw new Error('v0 did not return a chat ID')
          console.log(JSON.stringify(await getV2WriteResult(v2, chatId), null, 2))
          break
        }
        const chat = await createChat(prompt, { privacy })
        const chatId = chat.id || chat.chatId
        if (!chatId) throw new Error('v0 did not return a chat ID')
        const result = await getV1WriteResult(chatId, () => pollUntilComplete(chatId))
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'send_message': {
        const [chatId, ...messageParts] = args
        if (!chatId) throw new Error('chatId is required')
        const message = messageParts.join(' ')
        if (!message) throw new Error('Message is required')
        if (v2) {
          const sent = await v2.sendMessage(chatId, message)
          console.log(JSON.stringify(await getV2WriteResult(v2, chatId, sent), null, 2))
          break
        }
        const versionsBefore = await getVersionList(chatId)
        const prevVersionId = (versionsBefore.data || [])[0]?.id
        await sendMessage(chatId, message)
        const result = await getV1WriteResult(chatId, () => waitForNewVersion(chatId, prevVersionId))
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'get_version_list': {
        if (v2) throw new Error('get_version_list is available with v1 only. Use get_message_list for v2 chat history')
        const [chatId] = args
        if (!chatId) throw new Error('chatId is required')
        const result = await getVersionList(chatId)
        const versions = (result.data || []).map(v => ({
          id: v.id,
          status: v.status,
          createdAt: v.createdAt
        }))
        console.log(JSON.stringify({ chatId, versions }, null, 2))
        break
      }
      case 'get_chat_details': {
        const [chatId] = args
        if (!chatId) throw new Error('chatId is required')
        const result = v2 ? await v2.getChat(chatId) : await getChatDetails(chatId)
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'get_message_list': {
        if (!v2) throw new Error('get_message_list requires --api-version v2')
        const cursor = takeOption(args, '--cursor')
        const [chatId, limit, extra] = args
        if (!chatId || extra !== undefined) throw new Error('Usage: get_message_list <chatId> [limit] [--cursor <value>]')
        console.log(JSON.stringify(await v2.listMessages(chatId, { limit, cursor }), null, 2))
        break
      }
      case 'get_message': {
        if (!v2) throw new Error('get_message requires --api-version v2')
        const [chatId, messageId, extra] = args
        if (!chatId || !messageId || extra !== undefined) throw new Error('Usage: get_message <chatId> <messageId>')
        console.log(JSON.stringify(await v2.getMessage(chatId, messageId), null, 2))
        break
      }
      case 'create_chat_from_files': {
        if (!v2) throw new Error('create_chat_from_files requires --api-version v2')
        const privacy = takePrivacy(args)
        const [directory, ...files] = args
        if (!directory || !files.length || files.length > 100) {
          throw new Error('Use create_chat_from_files <projectDir> <file> [files] with 1 to 100 files')
        }
        const result = await v2.importFiles(readProjectFiles(directory, files), privacy)
        const chatId = result.chat?.id
        if (!chatId) throw new Error('v0 did not return a chat ID')
        console.log(JSON.stringify({ chatId }, null, 2))
        break
      }
      case 'download_chat_files': {
        if (!v2) throw new Error('download_chat_files requires --api-version v2')
        const [chatId, destination, extra] = args
        if (!chatId || !destination || extra !== undefined) {
          throw new Error('Usage: download_chat_files <chatId> <output.zip>')
        }
        console.log(JSON.stringify(await saveChatZip(v2, chatId, destination), null, 2))
        break
      }
      case 'config': {
        const [sub, ...subArgs] = args
        if (sub === 'profile') {
          const [action, ...rest] = subArgs

          if (action === 'list') {
            const config = readConfig()
            const profiles = Object.entries(config.profiles).map(([name, p]) => {
              const entry = {
                name,
                active: name === config.activeProfile,
                key: maskKey(p.key)
              }
              if (p.key.startsWith('env://')) {
                entry.resolved = resolveKey(p.key) != null
              }
              return entry
            })
            console.log(JSON.stringify({ activeProfile: config.activeProfile, profiles }, null, 2))

          } else if (action === 'set') {
            const name = rest[0]
            if (!name) throw new Error('Profile name is required')
            const key = takeOption(rest, '--key')
            if (!key) throw new Error('--key <value> is required')
            const config = readConfig()
            config.profiles[name] = { key }
            if (Object.keys(config.profiles).length === 1) {
              config.activeProfile = name
            }
            writeConfig(config)
            console.log(JSON.stringify({ ok: true, profile: name, active: config.activeProfile === name }, null, 2))

          } else if (action === 'delete') {
            const name = rest[0]
            if (!name) throw new Error('Profile name is required')
            const config = readConfig()
            if (!config.profiles[name]) throw new Error(`Profile "${name}" not found`)
            if (config.activeProfile === name) throw new Error(`Cannot delete active profile "${name}". Switch to another profile first.`)
            delete config.profiles[name]
            writeConfig(config)
            console.log(JSON.stringify({ ok: true, deleted: name }, null, 2))

          } else if (action) {
            // config profile <name> — switch active profile
            const config = readConfig()
            if (!config.profiles[action]) throw new Error(`Profile "${action}" not found`)
            config.activeProfile = action
            writeConfig(config)
            console.log(JSON.stringify({ ok: true, activeProfile: action }, null, 2))

          } else {
            throw new Error('Usage: config profile <list|set|delete|name>')
          }

        } else if (sub === 'show') {
          const { activeProfile, profiles } = readConfig()
          const selected = resolveCredential(globalOpts, { activeProfile, profiles })
          const maskedProfiles = Object.fromEntries(Object.entries(profiles).map(([name, profile]) => [
            name, { key: maskKey(profile.key) }
          ]))
          console.log(JSON.stringify({
            path: getConfigPath(),
            config: { activeProfile, profiles: maskedProfiles },
            keySource: selected?.source ?? null,
            keyProfile: selected?.profile ?? null
          }, null, 2))

        } else {
          throw new Error('Usage: config <profile|show>')
        }
        break
      }
      default:
        console.log('v0 API CLI — command results use JSON')
        console.log('')
        console.log('Usage: node scripts/v0.js <command> [args]')
        console.log('')
        console.log('Read:')
        console.log('  get_chat_list [limit] [offset]                    List chats (v1)')
        console.log('  get_chat_list [limit] [--cursor <value>]          List chats (v2)')
        console.log('  get_chat_details <chatId>                         Chat details')
        console.log('  get_version_list <chatId>                         List versions (v1)')
        console.log('  get_file_list <chatId> [--version <id>]           List files in chat')
        console.log('  get_file_content <chatId> [files...] [--version <id>]  Get file contents')
        console.log('  search_chats <query> [-f]                         Search chats (file-name search is v1 only)')
        console.log('  get_message_list <chatId> [limit] [--cursor <value>]  List messages (v2)')
        console.log('  get_message <chatId> <messageId>                  Get a message (v2)')
        console.log('')
        console.log('Write:')
        console.log('  create_chat <prompt> [--privacy p]                Generate from prompt')
        console.log('  send_message <chatId> <message>                   Send follow-up message')
        console.log('  create_chat_from_files <projectDir> <file> [files]  Import explicit source files (v2)')
        console.log('  download_chat_files <chatId> <output.zip>        Download a source archive (v2)')
        console.log('')
        console.log('Config:')
        console.log('  config profile set <name> --key <value>           Create/update profile')
        console.log('  config profile <name>                             Switch active profile')
        console.log('  config profile list                               List profiles')
        console.log('  config profile delete <name>                      Delete profile')
        console.log('  config show                                       Show config path and settings')
        console.log('')
        console.log('Global flags:')
        console.log('  --api-key <key>                                   Override API key for this call')
        console.log('  --profile <name>                                  Use specific profile for this call')
        console.log('  --api-version v1|v2                               Select API version (default v1)')
        console.log('  --                                                Treat remaining prompt, message, or search words as text')
    }
  } catch (err) {
    console.error('Error:', err.message)
    process.exit(1)
  }
}

if (require.main === module) {
  main()
}

module.exports = {
  getChatList, getChatDetails, getFileList, getFileContent, searchChats,
  createChat, sendMessage,
  getVersionList, getVersionDetails, findValidVersion,
  pollUntilComplete, waitForNewVersion,
  isValidContent,
  getConfigDir, getConfigPath, readConfig, writeConfig,
  resolveApiKey, resolveKey, maskKey
}
