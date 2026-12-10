# v0-skills

> Claude Code skill for v0 development

Use the v0 skill to find chats, retrieve generated source, and generate or revise an app using your project's conventions. Its CLI uses v0 Platform API v1 by default and supports v2 workflows through `--api-version v2`.

## Why agent-driven v0?

When you use v0 manually, you write prompts yourself. You have to describe your tech stack, conventions, and requirements from memory. The results need manual adaptation to fit your project.

With this skill, the agent does it all:

```
You: "Add a settings page"
  → Agent reads your codebase (Next.js 14, Tailwind, shadcn/ui, App Router...)
    → Agent crafts a detailed v0 prompt with your exact stack and conventions
      → Agent calls v0 API → receives generated components
        → Agent adapts imports, naming, routing to match your project
          → Code lands in your project, ready to use
```

**The agent is the best prompt engineer for your project** — it has read every file, knows every pattern, and translates your one-line request into a detailed v0 prompt that produces components matching your codebase from the start.

## Install

```sh
npx skills add ragingwind/v0-skills -g
```

## Usage

Set `V0_API_KEY` in the environment that starts your agent. Get a key in [v0 API key settings](https://v0.app/chat/settings/keys).

Invoke `/v0` in Claude Code, then ask for a task.

```text
Find my v0 settings-page chat and show me app/page.tsx.
Build a settings page in v0 using this repository's existing form components.
```

From this repository, check the CLI and list one chat in each API.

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
