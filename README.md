# v0-skills

> An [Agent Skill](https://agentskills.io/) for generating, revising, and retrieving UI with [v0](https://v0.app)

Give your coding agent access to the v0 Platform API so it can read your codebase, craft stack-aware v0 prompts, retrieve existing chats and generated files, or import and export projects.

## Why agent-driven v0?

When you use v0 manually, you write prompts yourself. You have to describe your tech stack, conventions, and requirements from memory. The results need manual adaptation to fit your project.

With this skill, the agent does it all:

```
You: "Use v0 to add a settings page to this app"
  → Agent reads your codebase (Next.js 14, Tailwind, shadcn/ui, App Router...)
    → Agent crafts a detailed v0 prompt with your exact stack and conventions
      → Agent calls v0 API → receives generated components
        → Agent adapts imports, naming, and routing to match your project
          → Code lands in your project, ready to use
```

**The agent is the best prompt engineer for your project** — it has read every file, knows every pattern, and translates your one-line request into a detailed v0 prompt that produces components matching your codebase from the start.

### What the agent can do

| Capability | Description |
|------------|-------------|
| **Analyze** your codebase | Reads relevant pages and components to identify the framework, UI patterns, styling, and import conventions. |
| **Craft** v0 prompts | Combines your requirements and project conventions into a prompt that covers behavior, UI states, and accessibility. |
| **Generate** components | Starts a v0 chat from the prompt and retrieves the generated source files. |
| **Iterate** on designs | Sends follow-up messages in an existing chat and retrieves the updated source. |
| **Integrate** into your project | Adapts imports, naming, and routing, installs needed dependencies, and runs project checks when you ask to integrate the source. |
| **Browse** existing v0 work | Lists and searches chats and retrieves files by path. Reads version history and selected versions in v1, and message history and current source in v2. |
| **Import** a project | Starts a v2 chat from the runnable project files you select. |
| **Export** project source | Downloads the current source files from a v2 chat as a ZIP. |

The skill uses v0 Platform API v1 by default and switches to v2 automatically when you ask for v2 workflows such as message history, project import, or ZIP export.

## Install

Requires Node.js 18 or newer and a coding agent that supports [Agent Skills](https://agentskills.io/) (such as Claude Code or Codex).

```sh
npx skills add ragingwind/v0-skills -g
```

## Usage

Create an API key in [v0 API key settings](https://v0.app/chat/settings/keys) and set `V0_API_KEY` in the environment that starts your agent (see [Authentication](skills/v0/scripts/README.md#authentication) for multi-account profiles):

```sh
export V0_API_KEY="your-api-key"
```

Mention `v0` in your request so the agent selects the skill. You can also invoke it explicitly with `$v0` in Codex or `/v0` in Claude Code.

```text
Find my v0 settings-page chat and show me app/page.tsx.
Build a settings page in v0 using this repository's existing form components and integrate it into app/settings.
Update that v0 chat to add a dark-mode toggle and show me the updated files.
Import this project into v0, then download the generated source as a ZIP.
```

## Local CLI & Development

If you cloned this repository, you can inspect and verify the bundled CLI directly:

```sh
node skills/v0/scripts/v0.js --help
node skills/v0/scripts/v0.js get_chat_list 1
node skills/v0/scripts/v0.js get_chat_list 1 --api-version v2
```

The v1 response lists chats in `data`. The v2 response includes `chats` and a pagination `cursor`.

## Documentation

- [Skill workflow](skills/v0/SKILL.md)
- [CLI commands, profiles, and tests](skills/v0/scripts/README.md)

## License

MIT
