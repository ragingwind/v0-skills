const { setTimeout: delay } = require('node:timers/promises')

const BASE_URL = 'https://api.v0.dev/v2'

function encodeId(id) {
  if (!id || id === '.' || id === '..') throw new Error('A v0 ID is required')
  return encodeURIComponent(id)
}

function chatPath(chatId) {
  return `/chats/${encodeId(chatId)}`
}

function messagePath(chatId, messageId) {
  return `${chatPath(chatId)}/messages/${encodeId(messageId)}`
}

function withPagination(path, { limit, cursor }) {
  const query = new URLSearchParams()
  if (limit) {
    if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) {
      throw new Error('limit must be an integer from 1 to 100')
    }
    query.set('limit', limit)
  }
  if (cursor) query.set('cursor', cursor)
  const encoded = query.toString()
  return encoded ? `${path}?${encoded}` : path
}

function createV2Client(getApiKey) {
  async function request(path, { body, signal } = {}) {
    const options = { headers: { Authorization: `Bearer ${getApiKey()}` }, signal }
    if (body !== undefined) {
      options.method = 'POST'
      options.headers['Content-Type'] = 'application/json'
      options.body = JSON.stringify(body)
    }
    const response = await fetch(BASE_URL + path, options)
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      const message = typeof body?.message === 'string' ? `: ${body.message}` : ''
      throw new Error(`v0 API HTTP ${response.status}${message}`)
    }
    return response
  }

  async function json(path, options) {
    return (await request(path, options)).json()
  }

  function listChats(pagination) {
    return json(withPagination('/chats', pagination))
  }

  async function searchChats(query) {
    const results = []
    const visited = new Set()
    const term = query.toLowerCase()
    let cursor
    do {
      const page = await listChats({ limit: '50', cursor })
      for (const chat of page.chats) {
        const name = chat.title || chat.id
        if (name.toLowerCase().includes(term)) {
          results.push({ chatId: chat.id, name, matchType: 'name' })
        }
      }
      cursor = page.cursor
      if (visited.has(cursor)) throw new Error('v0 API returned a repeated chat cursor')
      if (cursor) visited.add(cursor)
    } while (cursor)
    return { query, results }
  }

  async function waitForFiles(chatId, message) {
    const { id } = message
    const signal = AbortSignal.timeout(30_000)
    try {
      while (message.filesStatus === 'pending') {
        await delay(1_000, undefined, { signal })
        message = await json(messagePath(chatId, id), { signal })
      }
    } catch (error) {
      if (signal.aborted) throw new Error('Timed out waiting for the message files to be saved')
      throw error
    }
    if (message.filesStatus === 'failed' || message.finishReason === 'error') {
      throw new Error('The message did not save its files')
    }
  }

  return {
    listChats,
    searchChats,
    getChat: chatId => json(chatPath(chatId)),
    getFiles: chatId => json(`${chatPath(chatId)}/files`),
    listMessages: (chatId, pagination) => json(withPagination(`${chatPath(chatId)}/messages`, pagination)),
    getMessage: (chatId, messageId) => json(messagePath(chatId, messageId)),
    createChat: (message, privacy) => json('/chats', { body: { message, privacy } }),
    sendMessage: (chatId, message) => json(`${chatPath(chatId)}/messages`, { body: { message } }),
    importFiles: (files, privacy) => json('/chats/from-files', { body: { files, privacy } }),
    async downloadFiles(chatId) {
      const response = await request(`${chatPath(chatId)}/files/download`)
      return Buffer.from(await response.arrayBuffer())
    },
    waitForFiles
  }
}

module.exports = { createV2Client }
