Agent Policies injects composable behavioral instructions and Profile-bound delegation rules into Paseo agent sessions without modifying saved agent configurations or interfering with built-in subagents.

## How it works

When an interactive agent session opens or reopens, the `agent.open.before` hook evaluates your ordered list of policy rules against the session's provider, workspace path, root-versus-subagent hierarchy, and per-session composer overrides. Matching rules are rendered into a `<paseo-agent-policies>` block and appended to the session's system prompt.

Templates support dynamic placeholders:

- `{{profile:<slot>}}` resolves a bound Paseo agent profile on the daemon host (matching by profile ID first and by profile name as a fallback across synced hosts) and expands its `provider/model`, `modeId`, `thinkingOptionId`, `features`, and optional `notes` directly into ready-to-use `create_agent` parameters.
- `{{var:<key>}}` substitutes configurable lists or constraints stored alongside the policy so you can adjust delegated tasks without rewriting the prompt body.
- `{{agent.provider}}`, `{{agent.cwd}}`, `{{agent.workspaceId}}`, and `{{agent.id}}` expose session context.

The plugin ships with model-agnostic role presets so you can bind different Paseo profiles without hardcoding model names in prompts: `delegate-long-monitors` (`{{profile:monitor}}`, enabled by default for `better-paseo-antigravity`, `better-paseo-antigravity-custom`, and `antigravity` root sessions) hands off external blocking waits to independent Paseo subagents (`notifyOnFinish: true`) using ETA-based initial waits, tiered polling with over-ETA backoff, and runtime-aware waiting (preferring native interruptible `clock.sleep` over shell loops), then ends the turn immediately while leaving fast commands and built-in parallel subagents (`invoke_subagent`, `run_workflow`) untouched; `delegate-routine-chores` (`{{profile:chore}}`) offloads noisy, time-consuming read-only investigations, log triage, and cross-repo inventories; `delegate-independent-review` (`{{profile:reviewer}}`) provides low-noise, read-only cross-model code review and root-cause diagnosis on request or before major handoffs; and `custom-behavior-policy` covers general workspace rules.

For sessions that are already open, the `Policies` composer control shows which policies match the session alongside any turn-level attachments, and any policy can be attached to a single turn through the composer's `+` attachment menu, the `Policies` composer control, or `/policies <policy-id>`.

## Setup

Agent Policies requires Paseo 0.18.0 or later on the daemon and on each client app. It uses no external accounts, API keys, or third-party tools, and runs on macOS, Linux, and Windows.

Open **Settings → Plugins → Agent Policies** (or run **Manage Agent Policies** from the Command Center) to enable or edit rules, bind Paseo profiles to `{{profile:<slot>}}` slots, customize `{{var:<key>}}` variables, and preview the rendered system prompt against any provider and workspace directory.

## Capabilities, data, and limits

- **Settings storage (two-layer multi-host model)**:
  - **Shared baseline**: Stored through Paseo's plugin settings store (`$PASEO_HOME/plugin-settings/paseo-agent-policies/`), so tools such as Fleet Sync synchronize your policy library across machines automatically.
  - **Local host overrides**: Stored outside the synced plugin-settings folder in `~/.config/paseo/agent-policies.local.json` (respecting `XDG_CONFIG_HOME`). Each machine can override the master switch, individual rule switches, `{{profile:<slot>}}` bindings, `{{var:<key>}}` variables, or workspace filters locally without causing multi-host sync conflicts. Effective precedence is `Session Composer Override > Local Host Override > Shared Baseline`.
- **Data read**: Reads configured Paseo agent profiles (`paseo.config.get()`) and provider availability (`paseo.providers.snapshot()`) on the selected daemon host to populate dropdowns and expand `{{profile:<slot>}}` bindings. Makes no external network requests.
- **Session metadata**: Per-session draft overrides created from the composer control are stored in `agent.metadata["paseo-agent-policies.overrides"]`.
- **Limits**: Automatic system prompt injection runs when a session opens or reopens (`agent.open.before`). Toggling a policy mid-conversation on an already-open session does not rewrite its initial system prompt until the session reopens; use the `Policies` composer control, `+ → Agent policy`, or `/policies <id>` to attach a policy immediately to the current turn. Up to 64 policy rules are supported per host.
