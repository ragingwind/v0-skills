---
name: v0
metadata:
  author: "Jimmy Moon <ragingwind@gmail.com>"
description: >-
  Use when the user asks to find a v0 chat, retrieve its generated files, create
  or revise an app in v0, or import a runnable project into v0 or download its
  source ZIP. Use the project's usual coding or hosting workflow for local
  implementation or site publishing requests that do not ask for v0.
---

# v0 workflows

Use the [CLI reference](scripts/README.md) for command syntax and output fields.

## Select the CLI and API

1. Resolve `scripts/v0.js` relative to this `SKILL.md`. Use its absolute path in
   each invocation and keep the working directory in the target project.
2. Use the API version the user or prior output identifies. The CLI defaults to
   v1. Use `--api-version v2` for a v2 chat, message history, project import, or
   chat ZIP download. Use v1 for a requested `versionId`. When the version is
   unknown, find the chat in the relevant lists before making a write request.
3. If account selection or authentication is unclear, run `config show`. It
   reports the effective key source and profile with masked credentials. Use
   `--profile` when the user identifies a profile for this request. Follow the
   [profile setup instructions](scripts/README.md#authentication) when no key
   source is configured.

Proceed when you know which API and account the command will use.

## Find chats and retrieve source

1. Use the supplied chat ID. If the user gives a title, run `search_chats` and
   compare the matched titles and chat IDs.
2. Use `get_file_list` to find source paths. Use `get_file_content` with the
   exact paths the user asks for. Use `get_version_list` and `--version` for v1
   history. Use `get_message_list` or `get_message` for v2 message history.
3. If v1 reports `fallback: true`, tell the user which version supplied the
   files. If v2 returns HTTP 404 for source, report the missing source. Chat
   metadata and files have separate lookups.
4. Compare the returned paths with the request and report any missing paths.
   Include the encoding where applicable and the chat or version ID needed to
   find the files again. Change local files when the user asks to integrate the
   source.

## Generate or refine UI

1. Read the closest pages, components, and styling conventions in the target
   project. Put the required behavior, states, accessibility, and import
   conventions in the prompt. Give v0 concrete component names when they
   affect the result.
2. Use `send_message` for a change to an existing chat or `create_chat` for
   new work. Apply the requested visibility with `--privacy` when creating a
   chat. Keep the selected API version for every subsequent read or write.
3. Inspect the returned source. If a write reports an accepted chat ID with a
   file error, recover by reading that chat's files. Report the chat ID and
   any remaining error so the user can resume.
4. If the user asks for integration, adapt the imports and routing and run the
   target project's relevant checks.

The result includes the v0 chat ID, the delivered files or integration outcome,
and any checks you ran.

## Import or export a project

1. For a v2 import, select the files needed to run the app. Include package and
   framework configuration and referenced assets. Keep credential files and
   generated dependency or build output local. Pass project-relative paths
   explicitly to `create_chat_from_files`.
2. For a v2 export, use `download_chat_files` with the requested ZIP path.
   Report the saved path and byte count on success. If the path already exists,
   choose a new filename when that satisfies the request.
3. For a v1 chat, use `get_file_content` to retrieve source. If the user asks to
   migrate a v1 snapshot to v2, consult the [v0 migration guide](https://v0.app/docs/api/v2/guides/migrating-from-v1-to-v2).

Report the new chat ID for an import or the saved ZIP path for an export.
