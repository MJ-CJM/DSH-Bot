<p align="center">
  <img src="packages/dsh-bot/assets/logo-1024.png" alt="DSH-Bot" width="160" height="160">
</p>

# DSH-Bot

English · [中文](README.md)

**Your personal agent workspace.** Create Bots with their own roles, memory and tools in DeepSeek Harness. Keep working in ongoing conversations, collaborate, and receive results in the original chat.

**Download and install:** [DSH plugin community](https://awesome-dsh-plugin.com/p/MJ-CJM/DSH-Bot--packages-dsh-bot/) · [GitHub Releases](https://github.com/MJ-CJM/DSH-Bot/releases) · [Installation guide](#installation-and-compatibility)

**0.8.0 is an unpublished local candidate (npm package `dsh-botgroup`).** See the [0.8.0 release notes](docs/releases/v0.8.0.md) for features and verification scope. [Changelog](CHANGELOG.md). Check [GitHub Releases](https://github.com/MJ-CJM/DSH-Bot/releases) and [npm latest](https://www.npmjs.com/package/dsh-botgroup) for publication status and the available download version.

> **Back up the full profile before upgrading.** Read the rollback guidance below before using ACP.

## Meet Chief, Sidekick and Tally

Starting with 0.7.6, open **Bots** in a fresh installation to meet your three teammates. In **My Bots** or **Groups**, select a row to inspect details, roles and settings, or select **Chat** on the right to jump straight into the conversation (**Recent conversations** still opens chats on click); each empty chat introduces the Bot’s role with a prompt to try.

![Fresh Bot directory showing Chief, Sidekick and Tally](packages/dsh-bot/assets/showcase/en-team.png)

| Bot | What to ask for | Group mentions |
| --- | --- | --- |
| Chief · 总管 Bot | Give Chief a task. Chief can send work to Sidekick and bring the result back to your chat. | `@Chief` / `@总管` |
| Sidekick · 杂活哥 | Give Sidekick text to summarize, translate or turn into a draft using the model you choose. | `@Sidekick` / `@杂活哥` |
| Tally · 额度管家 | Ask for a task’s recorded token usage, including which stages have missing data. | `@Tally` / `@额度管家` |

**Credits.** The three built-in Bot roles come from [Grok Bot 小镇 (Grok Bot Town)](https://www.mdldm.club/grok-bots) on 麦当 mdldm’s knowledge site. We thank the original author for permission to use these cards and adapt them for DeepSeek Harness. Chief is based on [总管 Bot (M01)](https://www.mdldm.club/grok-bots/M01), Sidekick on [杂活哥 (OpenRouter, K01)](https://www.mdldm.club/grok-bots/K01), and Tally on [额度管家 (M05)](https://www.mdldm.club/grok-bots/M05).

### Try a handoff and check its usage

1. Choose an execution model in **Sidekick**’s settings.
2. Open **Chief**’s chat and send the message below. Sidekick returns the translation and three headlines to the same chat.

   > Ask Sidekick: “Translate this public notice into English and suggest three English headlines. Source text: 周六下午两点，社区图书馆有免费读书会。”

   ![Sidekick’s translation and three headlines delivered in Chief’s chat](packages/dsh-bot/assets/showcase/en-handoff.png)

3. Select **View usage for this task** on the receipt, or open **Tally** and ask “How many tokens did this task use?” If more than one task matches, include its task ID. In a group that includes Tally, reply to the message you want to check and type `@Tally How many tokens did this turn use?`

   ![Tally’s report for the same task showing the token breakdown and whether charges were reported](packages/dsh-bot/assets/showcase/en-usage.png)

These screenshots come from an isolated DSH profile with a scripted model. The numbers illustrate a single task. Tally reports the available measurements and identifies missing usage or provider charges.

**Upgrading an existing installation?** Your Bots, conversations and memories stay in place. The top of **My Bots** lists any default teammates you're missing; click **Add missing teammates** to add them in one step, or open "Give an existing Bot one of these roles" to hand a role such as Chief to a Bot you already have.

### Browse Bot & Group Town for one-click Bots and teams

Open **Bots → Town** to browse and search **126 built-in offline cards** (116 individual Bot cards and 10 team group cards, also adapted with permission from [Grok Bot 小镇 (Grok Bot Town)](https://www.mdldm.club/grok-bots)) across 10 districts (Teams, Essentials, Compute & Data, Office, Creator, Daily Life, E-commerce, Design, Finance and Coding):

- **One-click Bot setup**: fill in any card parameters to create a dedicated Bot. Its empty chat displays a starter prompt for one-click draft fill without sending messages or calling models automatically.
- **Reuse-first team assembly**: team previews automatically match and reuse compatible Bots you already have, create only the missing teammates, and save per-group roles, the collaboration playbook and a starter prompt.
- **My Town and portable bundles**: view lit cards alongside your saved custom Bots and teams. Save any Bot or ordinary group to **My Town** from its detail view or `···` menu, and export or import credential-checked portable JSON bundles (excluding chat history, private memories and execution authority).

Chat requires an available DSH model, and model services may charge for usage. Follow-up and collaboration have separate settings; opening Bots enables neither.

## Find everyday features

In 0.8.0 you can choose an engine per Bot and continue, stop or review usage in the same conversation. Ordinary groups follow each member’s engine after separate approval. Group or member model overrides use DSH.

In an ordinary group, choose a Codex member as the default responder. Even with an empty composer, click **Codex · Read only**, choose a permission and select **Save access**. You can also mention just one Codex member in a draft. Saving keeps the draft unsent. In a writable directory, allow edits for the next turn or choose **Always allow changes in this directory**. The button then shows **Codex · Can edit**. Saved access and instructions survive reopening the group for the same member, account and directory. After upgrading DSH from rc.3 to rc.4 with the same local Codex program and model, verify the account here and grant fresh access for this group. Private chat settings stay unchanged. Click the button again to return to read-only access or revoke permission. Completed edits stay on disk. Broadcasts and rounds do not inherit edits.

In an ordinary group, native DSH members can exchange requests and replies repeatedly using the group messaging tool. A single responder can also use a bounded text handoff. The Bot can send a reply consisting entirely of lines like `@PPT Bot: Prepare three slides`, one per recipient. Recipients can pass work to other members. Each member gets at most one text handoff per turn. The initial responder summarizes the results. Incidental mentions, quotes, examples in code blocks, ambiguous names and nonmembers are ignored. Rounds, broadcasts, attachments and supervised tasks keep their own rules.

For external recipients, choose a responder, compose the task and click **@ External team**. Review the external members, select the ones who may receive work and confirm. All external engines are read-only for this turn. No recipient inherits the sender’s write access. Ordinary sends do not substitute another engine for an unauthorized external member. Check execution details for actual deliveries and results.

If Antigravity is unavailable after a restart, open the member’s engine settings, select **Antigravity** and click **Check sign-in and models**. Once it shows **Ready**, return to the group and use **@ External team** to review the recipients for this turn.

**Enable external engines** (off by default). Back up DSH data and custom storage locations. Go to **Bots → Advanced settings → Execution engine → Enable external engines**. DSH saves the switch in your active profile for all Bots. Switching alone takes effect immediately. Finish active external tasks before disabling. Settings and history are retained.

Open **Setup guide** for verified CLI versions. After installation or sign-in, choose **Detect again**. You can check login from the engine details. Detection makes no model requests. Select and authorize the engine separately in each Bot chat. Direct local integration requires an Apple silicon Mac with DSH subagent 0.3.0-rc.2, 0.3.0-rc.3 or 0.3.0-rc.4. Availability depends on the verified program, login method, model and permissions. Providers may charge for usage. Private chats pass the history and materials you approve. Groups use separate threads with optional work instructions and do not automatically receive private conversations or memories.

**Antigravity** accepts only `agy` 1.6.0 or 1.6.1 binaries that pass file permission checks and match a recorded SHA-256 digest. Run `agy login --status` in a terminal to check your existing Google sign-in. If signed out, run `agy login`. In the engine details, choose **Check sign-in and models**. The CLI goes online to verify sign-in and list models and reasoning levels without sending chat content. Check again after switching accounts. A configured `GEMINI_API_KEY` or `DSH_BOT_ANTIGRAVITY_API_KEY` takes precedence over Google sign-in. Keep keys out of chat. This check does not verify inference access or quota. Antigravity supports private and ordinary group chats. One-off dispatch is unavailable.

**Before rolling back**, keep a copy of the upgraded data. First use of an ACP engine writes an `acp-fence` marker that older builds may reject. Restore the previous plugin, settings, sessions and data together from the same backup. Never delete the marker or replace only the plugin.

| What you want to do | Where and what happens |
| --- | --- |
| Browse Town or save your lineup | Bots → Town. Install from 126 offline Bot and team cards, or manage, import and export custom cards in My Town. |
| Use search, files, Shell or MCP in a group | Use the selected Bot’s configured tools under native approval and sandbox rules; private results still pass checked return boundaries. |
| Ask a Bot outside the group | In an ordinary group, ask the Bot directly or ask a member to consult it and report back. Expand the relay to inspect the actual exchange. |
| Review and read group replies | Held private-memory or local-tool replies auto-expand above the composer for batch approval or one-click always-allow. Fold individual replies or the whole round while keeping your reading position. |
| Record a group message as memory | Use “Just note this down: …” or select **Record memory only** from `+`. Members save separate private memories; the group receives status only. |
| Set up automatic collaboration | Bots → My Bots → Automatic collaboration. View the current state and expand the setting to change it. |
| View tasks and follow-up | Bots → select the Bot (Tasks & messages) or group (Activity). Explicitly enable follow-up for that Bot/group. |
| Add materials and continue | The Bot/group → Materials. Select the exact task and text file; the original question is kept by default, with optional additional requirements. |
| Find pending work | Bots → Tasks needing your attention. Return to the original conversation to provide input, verify results or use native questions/approvals. |
| Manage roles, groups and memory | Bots → My Bots → select a Bot for its details (or select Chat on the row to open its chat), inspect Groups & roles in Overview, and manage its persona and saved memories. |
| Manage groups and collaboration | Bots → Groups → select a group row (or Manage group / right-side Materials and details in chat). Use the unified Members & roles, Collaboration rules, Activity and Settings tabs to edit members and per-group roles inline, manage direct reply permissions, save routing and playbooks in one step, or use Team recipes and Save Team to My Town. |
| Configure optional services | Advanced settings in Bots. Continue everyday tasks in the Bot/group conversation. |

### Review a fact saved by a model

When the model saves a private memory with `kind=fact`, it stays under review, even when pinned. Open **Private candidates & history** in the Bot’s memory settings and switch to the candidates tab. Choose **Review privately** to check the text, tags and pin status before confirming for this Bot only. Workspace exports and memory graph copies omit these facts until confirmation. Sharing with other Bots requires a separate decision.

### Delete a Bot or an ordinary group

Stop active work or wait for it to finish. Back up any data you want to keep.

- **Also delete this Bot’s native DSH main session** is selected by default. Only the session uniquely bound to that Bot’s identity is eligible. Names are never used to find a match. Clear the checkbox to keep the session. Memory and private files have separate controls.
- **Delete group** also removes the ordinary group’s native main session. Member Bots, private chats, private memories and work subsessions remain. Choose **Archive group** to keep the entire group.

The session normally disappears from the list immediately. If DSH still holds it open, the plugin checks again on release or at the next startup. Removal requires a local JSONL v4 session with verifiable ownership on macOS or Linux. Unverified data stays in place. Recheck the group and native session lists after restarting. The plugin moves the session to `dsh-bot-session-recovery` under the DSH data directory. Protect this potentially sensitive copy. There is no automatic purge or one-click restore. The copy contains only the main session and cannot restore the entire Bot or group.

### Automatic collaboration, results in the original chat

Supergroup reuses DSH's native subtasks, models, tools and approvals. Existing Bots can form a team for the task and request support from other existing experts during collaboration. You do not need to select every member in advance. Inspect real members, execution, usage and public results in the group, add task input or stop collaboration.

Shared inputs are the current task text, explicitly selected materials and authorized results. Private chats and private memories are not automatically handed to teammates in full. A working directory is not a file sandbox. Actual answers and delegation depend on the model, tools, permissions and task materials.

### Add missing materials or connections, then continue the same work

The Materials page shows the original task and authorized readers, and lets you select bounded text files directly. When a connection blocks a task, open its connection and credential settings from that work. **A ready connection still requires an explicit continuation**; saving configuration does not automatically replay the task.

The work directory collects items needing input or review, unknown outcomes and available native question/approval entry points. Opening or reading an item does not resolve it. Approvals remain in native controls. If execution or delivery is uncertain, verify the existing operation before continuing; it is not automatically rerun.

### Optional, unscheduled follow-up

Use **Bots → the Bot/group → Tasks → Turn on follow-up** for the current Bot or group. Viewing and refreshing locally makes no model requests and requires no GitHub account or external credentials. Following and executing work are separately authorized.

Supported task cards offer **Follow this task**, prefilling the name, available condition and an editable deadline. Observe completion of a native subtask or the next GitHub CI result from an already configured source, or register an item with a manual completion condition. **Edit or cancel before saving; opening the form creates no watch.** A matching result becomes a review card without automatically starting a model or repeating the task.

Registration through a personal Bot chat uses native tool approval. A group-chat proposal takes effect only after explicit confirmation. Stop an item or pause observation for its Bot/group. This feature **does not provide timed reminders** and needs a running local DSH Host. Ordinary schedules continue to use native DSH facilities.

### Trace and review memory changes

Each Bot has independent memory. Open **Recent memory changes** in its memory page to inspect sources, timestamps and before/after differences. For an eligible historical version, explicitly choose **Restore as new revision**. This cannot revive forgotten, revoked or currently inaccessible content.

With the Bot's memory enabled, use **Memory → Group work this Bot joined** to find work it actually participated in and can still access, and open its source. **Ask in direct chat** in a group member's menu prepares a referenced draft for you to send. Finding group work does not automatically save it as long-term memory, and private memories are not automatically shared.

### Save team preferences and use ordinary groups on demand

In a group’s **Members & roles** tab, select **Edit members & roles** to add, remove, reorder members and edit **per-group roles** inline (without a modal dialog, with unsaved-changes leave protection), and manage per-member **direct group reply permissions** in the same tab. **Team recipes** and **Save Team to My Town** live under **Settings**; Team recipes previews the current team automatically so you can save directly, with import and JSON editing under advanced controls and export in the preview. Preview role mappings and explicitly confirm membership changes before applying. Recipes contain team preferences without chats, memories, credentials or execution authorization. **New members may read only records explicitly authorized for the current audience; joining does not grant all earlier history.**

In **Collaboration rules**, configure routing mode, local on-demand speaker selection, the **collaboration playbook** (shared workflow guidance that never overrides user instructions or permissions) and the **starter prompt** in one draft saved together. New natural groups without a leader default to local on-demand selection: when no member is @mentioned, the group matches keywords across per-group roles, Bot names and descriptions locally without calling a decider model, and if nobody matches the first member in the list replies; type `@everyone` when every member should answer. The playbook guides how teammates split work after pickup. Explicit mentions, replies and rounds take priority, and member answers still use models. Existing groups keep their preferences. Automatic Supergroup teams collaborate around the task without ordinary-group routing configuration.

On-demand selection determines who receives the first message. Turning it off starts with everyone. For a handoff, describe the dependency, for example “Have the developer propose a design, ask QA for an edge case, revise the design, and send it back to QA for verification.” Native DSH members with the group messaging tool can ask, reply and follow up within the same task. Further exchanges depend on actual requests, replies, permissions and the remaining budget. For coordinated acceptance, choose leader routing and enable continuous supervision.

In an ordinary group, use **Replies** below the composer to choose one Bot, **All Bots**, or **Only when mentioned**. The choice is saved per group. Select **Group default** to restore the original rule. An explicit @mention or a reply to a member takes precedence for that message. In mentions-only mode, unaddressed messages stay in the group history without calling a model. Choosing a responder does not grant permission to edit files.

Ordinary groups support up to 16 members by default, with up to 4 responding concurrently. Lower member or per-turn limits configured on the host still apply.

The group @ menu lists available members and @everyone. In an ordinary group, write “Ask Jarvis: which migration tasks are still open?” for a reply from Jarvis in the group. To have a member report back, reply to that member’s message with “Ask Jarvis which migration tasks are still open.” Jarvis answers the member, who then replies in the group. Expand the relay in the group to inspect the delivered question, intermediate answer, and final report within the current readers’ permissions. Jarvis’s incoming and outgoing markers open the original text for that delivery. If the question refers to “this,” enter the topic you want to share, or select “Use the quoted excerpt” and edit it before sending. Guest queries use shared material by default. If an answer uses private material, you normally confirm each step separately.

You can approve both steps for this and future requests through the same member in this group. Check the recipients before confirming. For tool results, the default covers local tools only. You can also opt in to replies containing private memories. If this reply already uses private memory, you can still approve it just once. Revoke this permission at any time under “Members & roles” in group details. Changing the group membership resets it. Earlier pending requests still need your approval.

Newly created ordinary groups (including Town teams) enable direct group replies for initial members by default so they can reply directly after using local tools or memory while private chats and private memory stores remain isolated; adjust any member’s permission anytime in **Members & roles**. When unapproved private-memory or local-tool replies are held for owner review, the composer review queue expands automatically so you can preview same-round replies together, deselect any replies to hold back, send once, or choose one-click **Send and always allow in this group**. Replies that arrive during review wait for the next batch. In an ordinary group, write “Just note this down: …” or reply to a message with “Just note this down” to save it in members’ own memories and report the write status in the group.

You can expand or collapse each question and reply. In multi-member rounds, long replies start as a single line. Short replies and individually addressed answers start open. Once two Bot replies have arrived, you can expand or collapse all replies in that round.

![Ordinary group collaboration and member execution example](packages/dsh-bot/assets/showcase/en-group.png)

This earlier screenshot shows a custom group with its own members.

Native background tasks, result review, ordinary schedules, Bot messages, and optional document-snapshot analysis and working-method evaluation remain available through task/management entry points. Configure advanced execution and external connections when needed; neither is required to start a Bot conversation.

### Group leaders and task plans

Choose a leader under Collaboration rules in an ordinary group. Without a saved reply override, the leader handles general questions and quoted follow-ups. Explicit mentions can address individual members. The right rail tracks user messages. Task history groups related prompts, rework and retests under one task.

For staged work, enable continuous supervision under Collaboration rules and choose a leader using a native DSH model. Follow the group reply rule or address the leader alone. New groups built from Town templates T02, T05, T06, T09 and T10 use the designated coordinator with supervision enabled. Existing groups keep their settings. Private skills use the separate `selfSkillBotIds` option.

Start your request with “Host a 3-round debate” or “Run 3 rounds of discussion” followed by the topic. After the chair opens, other enabled members take turns in group order. Each receives the preceding speech. Three rounds with two speakers require six published speeches and one automatic ruling. The chair receives the decision task only after all speeches arrive. Pending approvals, blockers, cancellations and unknown outcomes do not count as completed speeches. Track the current speaker and next step or stop the task in the progress view. For other staged work, the leader can submit a plan with dependencies.

The leader can review completed stages, failures and inactivity, then dispatch more work, request repairs or summarize. The task view distinguishes submitted work from blockers, stale versions and pending verification. See the [changelog](CHANGELOG.md) and [configuration and API notes](docs/dsh-api-notes.md).

## Installation and compatibility

| Scope | Current status |
| --- | --- |
| This version | `0.8.0` is an unpublished local candidate. Check [GitHub Releases](https://github.com/MJ-CJM/DSH-Bot/releases) and [npm](https://www.npmjs.com/package/dsh-botgroup) for publication status and available assets. |
| Candidate archive | `dsh-botgroup-0.8.0.tgz`. Use SHA-256 to tell local builds of the same version apart. |
| Host setup | Use the official web-app with one copy of dsh-botgroup. The DSH 0.3.0-rc.2 development checks and Desktop 0.3.0-rc.4 checks covered different features. See the release notes for details. |
| Host range | Manifest: `>=0.2.1-rc.2 <0.3.0`. Development baseline: `0.2.1-rc.2`. A prerelease may be filtered by the installer. No claim of support for 0.3.0 stable or later. |

The native design needs no replacement web-app, three-Client adapter package or Bot-mode switch. The previous rc.3-specific `dsh-bot-web-app` belongs to the older delivery. Active legacy installations must be migrated to the official composition in a staged copy, retaining current settings and data. Never select both web-app bundles or exempt the old adapter for an unreviewed host version.

### Download versions

Open [DSH-Bot in the DSH plugin community](https://awesome-dsh-plugin.com/p/MJ-CJM/DSH-Bot--packages-dsh-bot/) for the plugin listing, download entry and npm installation information. Check the version shown there against the matching GitHub Release before installing.

The public npm package is **[dsh-botgroup](https://www.npmjs.com/package/dsh-botgroup)**. The DSH-Bot product brand, plugin ID and data directory remain DSH-Bot/`dsh-bot`. The local candidate archive is `dsh-botgroup-0.8.0.tgz`. The fixed download name `dsh-bot.tgz` points to the actual latest release archive; check the version after downloading.

Open the relevant [Release](https://github.com/MJ-CJM/DSH-Bot/releases), read its compatibility notes, and download the plugin tgz and checksum file from that same release. On macOS, for example:

```sh
shasum -a 256 -c dsh-bot.tgz.sha256
```

In DSH, use **Plugins → Add plugin → Install third-party plugin**, select the tgz, enable it as instructed, then fully quit and reopen DSH. Source-code archives are not prebuilt plugins. Community listings may update later than a release. Check the displayed version and use the matching archive and checksum.

### Upgrade and migration

See the [0.8.0 release notes](docs/releases/v0.8.0.md) for installation and migration requirements. Verify the download using the matching checksum and install in the validated host configuration.

To migrate from the old `dsh-bot` package, stop the Host and back up the complete profile and data. Remove the old package through native plugin management, then install `dsh-botgroup`. Before restarting, inspect the profile's `cordis.patch.yml`: if the original `id: dsh-bot` override has `name: dsh-bot`, change only that name to `dsh-botgroup`. Keep its ID, config and dataDir; do not add a name where none exists. Keep only one package dependency/bundle selected, and review old references in custom includes/templates separately. See the [migration notes](https://github.com/MJ-CJM/DSH-Bot/releases/tag/v0.6.7).

Before upgrading, back up the original profile and complete data and keep the storage location. Do not delete Bots or reset data as an upgrade step. Keep history and settings written after upgrading. Restore this transaction’s profile snapshot only if its installed state is unchanged; otherwise use a targeted reverse migration, never overwrite current data with an old full backup. Upgrading does not automatically authorize external connections, paid execution or sharing.

## Validation and limits

See the [0.8.0 release notes](docs/releases/v0.8.0.md) for archive verification instructions and upgrade coverage.

On an Apple silicon Mac running DSH Desktop 0.3.0-rc.4, separate checks removed the empty main session of a duplicate test Bot and the native main session of an ordinary test group. Both recovery copies were verified after restart. The original Bot with the same name remained. A separate local build verified Google sign-in, the model list and reasoning levels with `agy` 1.6.1 without sending a message.

These checks do not verify live inference or quota for this candidate, paid-model quality, external IM messaging, Windows compatibility or other untested host combinations. Tasks need a running local Host. Cloud hosting, execution after system exit, and system/mobile push are not provided. Uncertain execution outcomes are not automatically replayed.

## Updates and feedback

[Releases](https://github.com/MJ-CJM/DSH-Bot/releases) · [Report an issue](https://github.com/MJ-CJM/DSH-Bot/issues) · [Security feedback](SECURITY.md)

Include DSH/plugin versions, reproduction steps and redacted screenshots or errors. Do not post keys, private conversations or full profiles.

MIT · Copyright © 2026 MJ-CJM. Third-party notices ship with the package.

## Local development

Requires Git, Node.js `^22.19.0 || >=24.0.0` and pnpm `11.28.5`. Use the repository wrappers; no global installation is required:

```sh
scripts/pnpm install --frozen-lockfile
scripts/pnpm check
scripts/pnpm check:docs
scripts/pnpm pack:plugin
```

Run Host checks from the repository root in the isolated directory:

```sh
DSH_HOME="$PWD/.dsh-dev" scripts/dev-profile.sh
# For another compatible 0.2.x CLI, explicitly select compatibility checking and record its version:
DSH_HOME="$PWD/.dsh-dev" scripts/dev-profile.sh --compatible
```

`check` checks current source. Use `scripts/pnpm test:release` for old-package upgrade regression; prerequisites are in [Contributing](CONTRIBUTING.md). `dev-profile.sh` verifies installation and dump-config only; it does not start a Host or supply Bot-mode adapters. Full Host/browser validation needs a matching environment and must run serially. Preserve existing data and evidence in `.dsh-dev`.

Read [Contributing](CONTRIBUTING.md) before submitting changes, and [Security](SECURITY.md) for sensitive reports.
