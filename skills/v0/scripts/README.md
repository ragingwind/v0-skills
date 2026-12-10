# v0 CLI reference

Use Node.js 18 or newer. From the repository root, run
`node skills/v0/scripts/v0.js --help` to see
supported commands. From another project, use the absolute path to the installed
skill's `scripts/v0.js`. The CLI prints results as JSON and errors to standard
error. Help is plain text and can be read before you configure an API key.

## Authentication

Set `V0_API_KEY` in the environment that launches the CLI or agent. Get a key in
[v0 API key settings](https://v0.app/chat/settings/keys).

For multiple accounts, configure a profile with an environment variable
reference. Set `V0_TEAM_API_KEY` before using the profile.

```sh
node skills/v0/scripts/v0.js config profile set team --key 'env://V0_TEAM_API_KEY'
node skills/v0/scripts/v0.js config profile team
node skills/v0/scripts/v0.js config show
```

The key precedence is `--api-key`, `--profile`, `V0_API_KEY`, then the active
profile. `config show` includes `keySource` and, when a profile supplies the key,
`keyProfile`. It masks stored key values. `config profile list` lists profiles.
`config profile delete <name>` deletes an inactive profile.

## Commands

The v1 API is the default. Add `--api-version v2` to choose v2. Add
`--profile <name>` to select an account for a command.

Quote prompts, messages, and search queries as one shell argument. Use `--`
before free text that contains option tokens. Put options before the separator.
For example, `send_message chat_id -- Explain --api-version v2` sends the text
`Explain --api-version v2` to the selected API version.

| Command | v1 | v2 |
| --- | --- | --- |
| `get_chat_list [limit]` | Optional positional `offset`. Returns `data`. | Optional `--cursor <value>`. Returns `chats` and `cursor`. |
| `get_chat_details <chatId>` | Chat details. | Chat details. |
| `search_chats <query>` | Title search. `-f` adds a scan of files across chats. | Title search. Use `get_file_list` for filenames in a specific chat. |
| `get_file_list <chatId>` | Optional `--version <id>`. | Current source paths and encodings. |
| `get_file_content <chatId> [files...]` | Optional `--version <id>`. | Current source. Pass exact project-relative paths to select files. |
| `get_version_list <chatId>` | Lists v1 versions. | Use message history. |
| `get_message_list <chatId> [limit]` | | Optional `--cursor <value>`. Returns `messages` and `cursor`. |
| `get_message <chatId> <messageId>` | | Reads one message. |
| `create_chat <prompt> [--privacy <value>]` | Returns `chatId`, `versionId`, `demoUrl`, and files. | Returns `chatId` and files. |
| `send_message <chatId> <message>` | Waits for a new version and returns its files. | Returns `chatId`, `messageId`, and files after saving. |
| `create_chat_from_files <projectDir> <file> [files...]` | | Imports 1–100 explicit files. Accepts `--privacy <value>` and returns `chatId`. |
| `download_chat_files <chatId> <output.zip>` | | Writes a ZIP to a new path and returns `chatId`, `path`, and `bytes`. |

Use `public`, `private`, `team`, `team-edit`, or `unlisted` for `--privacy`.

### v1 version selection

For v1 source reads without `--version`, the CLI selects the newest completed
version it finds with usable files. `fallback` indicates that the file lookup used
an older version. File reads omit empty and `GENERATING` content and report the
number removed in `filtered`. Generation and follow-up results return the files
provided by the version endpoint.

### v2 source and message history

Pass the previous response's cursor as `--cursor` for the next list page.
The v2 file commands return the project-relative path in `name`. When content
is requested, `source` uses the accompanying `encoding`, either `utf8` or
`base64`. Decode Base64 before writing binary files.
When any explicitly requested paths are absent, the response lists them in
`missing` and returns the files that matched.

For v2 imports, pass the project root and the exact files to upload. For a ZIP
download, pass a path whose parent directory exists. Reuse the chat ID from an
accepted-write error to retry a file read.

## Verification

Run the deterministic CLI suite without a v0 account.

```sh
node --test skills/v0/scripts/v0.cli.test.js
```

With a configured key, the v1 live read suite prints aggregate counts in summary
mode.

```sh
node skills/v0/scripts/v0.test.js --summary
```

Pass `--write` to the live test only when you intend to create a v0 chat and
consume generation credits.
