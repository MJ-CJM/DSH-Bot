<p align="center">
  <img src="packages/dsh-bot/assets/logo-1024.png" alt="DSH-Bot" width="160" height="160">
</p>

# DSH-Bot

English · [中文](README.md)

**Build a team of Bots in DeepSeek Harness.** Keep a running conversation with one Bot, or give a group a task. A developer and a tester can check each other’s work until the leader brings the result back to the group. Each Bot can use its own engine.

[Install or upgrade](#installation-and-compatibility) · [Walkthrough](#walkthrough) · [Meet the Bots](#meet-chief-sidekick-and-tally) · [DSH plugin community](https://awesome-dsh-plugin.com/p/MJ-CJM/DSH-Bot--packages-dsh-bot/) · [Changelog](CHANGELOG.md)

**0.10.1** · [Feishu and Bot computers](#0101-feishu-and-bot-computers) · [Codex handoff and upgrade](docs/releases/v0.10.1.md) · [GitHub Release](https://github.com/MJ-CJM/DSH-Bot/releases/tag/v0.10.1) · [npm 0.10.1](https://www.npmjs.com/package/dsh-botgroup/v/0.10.1) · [Download verification](https://github.com/MJ-CJM/DSH-Bot/releases/download/v0.10.1/PUBLICATION_VERIFICATION.json)

## Walkthrough

Start with a parking fee question, then use the same rules to build a small Node.js module. [Install the plugin](#installation-and-compatibility), configure a working model in DSH and open **Bots** in the sidebar. To try chat without writing files, stop after the one-off question or [translate a notice with the built-in team](#try-a-handoff-and-check-its-usage).

[Create a Bot](#create-a-bot-and-start-a-chat) · [Create a group](#create-a-bot-group) · [Pick a recipient](#ask-only-tester-for-one-reply) · [Give Chief a project](#give-chief-a-development-request) · [Use a team template](#browse-bot--group-town-for-one-click-bots-and-teams)

![Bots in the DSH sidebar with New Bot and Create group at the top of My Bots](docs/screenshots/v091/en-directory.png)

> The GIFs and screenshots show DSH-Bot `0.9.1` running in DSH `0.4.0-rc.1`. The bar above each recording describes the current step. A scripted model provides the example replies and usage figures. See [Validation and limits](#validation-and-limits) for live model results. Your provider may charge for messages.

### Create a Bot and start a chat

1. Select **New Bot** at the top of **Bots**. Name it `Developer`. Try this role description.

   > Build small Node.js modules. Check the business rules and ask about ambiguous requirements.

2. Keep the DSH default model and select **Create and chat**. The conversation opens with no messages sent.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/v091/en-create.png">
  <img src="docs/screenshots/v091/en-create-bot.gif" alt="Create Developer, enter the role, open a direct chat and check the four parking fees">
</picture>

[Open the GIF · Create a Bot and chat (12 seconds)](docs/screenshots/v091/en-create-bot.gif)

Send Developer this question.

> Parking is free for 15 minutes. Each additional 30 minutes or part thereof costs 300 cents. What are the fees for 15, 16, 45 and 46 minutes?

Expect **0, 300, 300 and 600 cents**. At 45 minutes, subtracting the free period leaves exactly one 30-minute block.

<details>
<summary>See stills of the Bot form and first conversation</summary>

<img src="docs/screenshots/v091/en-create.png" width="540" alt="Developer with a role description and the Create only and Create and chat buttons">

![Developer explains why the second charge starts at minute 46](docs/screenshots/v091/en-direct.png)

</details>

### Create a Bot group

1. Return to **Bots → New Bot**. Name the second Bot `Tester`, enter this role and select **Create only**.

   > Verify results against the original request. Check boundaries and provide reproducible inputs for defects.

2. Select **Create group** and name it `Parking fees`. Check **Chief**, **Developer** and **Tester**. The member list may show Chief as **总管 Bot**. If Chief is missing, choose **Add missing teammates** under **My Bots**.
3. For everyday questions, keep **Pick one automatically**. For this example, set **Collaboration** to **Leader coordinates**, select **Chief** as leader and check **Supervise delivery**. Keep the dedicated group workspace and choose **Create group**.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/v091/en-supervised-form.png">
  <img src="docs/screenshots/v091/en-create-group.gif" alt="Select three members, enable supervised delivery with Chief, ask Tester once and see the recipient return to Chief">
</picture>

[Open the GIF · Create a group, choose a leader and ask Tester once (19 seconds)](docs/screenshots/v091/en-create-group.gif)

<details>
<summary>See stills of the group form and settings for an existing group</summary>

![The Parking fees group with three members, Chief selected as leader and Supervise delivery checked](docs/screenshots/v091/en-supervised-form.png)

In an existing group, select **Collaboration** in the header, change the leader or supervision setting, then choose **Save collaboration settings**. For a single question, use **Send to** instead.

<img src="docs/screenshots/v091/en-supervised.png" width="584" alt="Existing group settings showing the leader, supervision option and save button">

</details>

### Ask only Tester for one reply

Below the group message box, choose **Send to → Tester**. Everyone in the group can see the message. Only Tester receives the request to answer.

![The Send to menu lists Chief, Developer and Tester](docs/screenshots/v091/en-picker.png)

> The first 15 minutes are free, then each started 30-minute block costs 300 cents. Which of 15, 16, 45 and 46 minutes are most likely to cause mistakes?

After you send it, look for **Send to Chief** below the message box. The next message follows the group setting again.

<details>
<summary>See Tester’s reply and the restored recipient</summary>

![Tester answers the boundary question and the composer switches back to Chief](docs/screenshots/v091/en-group.png)

</details>

### Give Chief a development request

This step writes files and runs tests. Check that all three members use working native DSH models and that group task tracking is on. Open **Group folder** to confirm the project is empty and writable. Make sure Node.js 22 is available. Select only Chief under **Send to** and send the whole request as one message.

```text
Build a parking fee module in fee.cjs in this empty Node.js 22 project.
Callers use const fee = require('./fee.cjs'). Export it with module.exports = fee.
fee(minutes) returns an integer number of cents. Accept only integers from
0 to 1440 inclusive. Throw RangeError for any other input.
The first 15 minutes are free. For minutes 16 through 120, charge 300 cents
per started 30-minute block. For the portion above 120 minutes only, add
500 cents per started 60-minute block. Cap the total at 3000 cents.
Examples in minutes → cents
0 → 0, 15 → 0, 16 → 300, 45 → 300, 46 → 600, 120 → 1200,
121 → 1700, 180 → 1700, 181 → 2200, 1440 → 3000.
You may create supporting files. Stay offline. Do not install or commit anything.
```

Open **Execution details** to see who wrote the implementation and tests, which command ran and how many tests passed. In a live run of the Chinese request, the tester created `fee.test.cjs` and `node --test fee.test.cjs` passed **11/11** on the first run. The number of generated tests can vary.

- **If a test fails**, check its expected value against the request. At 120 minutes the fee is 1200 cents. The next 500-cent charge starts at 121 minutes. For a confirmed bug, check that the original developer fixes it and the same tester reruns the unchanged suite.
- **If DSH asks for approval**, check the directory, files and command before deciding. A denied action, missing test evidence or disputed expectation calls for review before accepting delivery.

For a group discussion, try a [three-round review of a refund policy](#try-a-red-blue-review).

## 0.10.1 Feishu and Bot computers

Open **Bots → My Bots**, choose a Bot and open **Settings**. Both options below are off by default.

- **Message channels.** Pair one or more Feishu apps through `@xmanrui/dsh-im` and grant access by sender and conversation. Continue the same Bot conversation in DSH. Check **Send to** before replying. Choose **DSH only** to keep the message local or select one authorized DM, group or topic. Feishu uses the DSH model approved for the channel, even when local messages use Codex.
- **Bot computer.** Give the Bot a local Docker environment with its own storage. Try “Use your computer to run the tests and save the results.” Open **Tasks and results** to review the output. Installing tools and using the computer from Feishu each require permission. Your project directory stays separate.

**Connecting Feishu for the first time** · [Screenshots and setup guide in Chinese](docs/acceptance/bot-computer-feishu-2026-12-28/channel-onboarding.md)

1. Go to **Bot settings → Message channels**. If every app is already linked, add a dedicated app. Each Feishu app can serve one Bot.
2. Select **Open Feishu settings** or use **DSH Settings → IM bots → Feishu**. Scan with Feishu or connect an existing app manually. Check the requested permissions and app visibility first. The QR flow may request group messages without an @mention.
3. Once the app is online, choose **Return and check**, verify its identity and confirm the binding. Generate a pairing code, send it to the bot in a Feishu DM, then verify the sender in DSH and select **Save and enable**. Pair a group separately using an @mention.

On supported desktops, expand **Bots** in the workspace list to open main chats and groups directly. Switching engines reuses the Bot’s directory and the last confirmed account source and model for each engine. Feishu-linked members can join a DSH group. Group messages stay in that group.

[Setup guide](docs/acceptance/bot-computer-feishu-2026-12-28/guide.md) · [Switch engines](docs/acceptance/bot-computer-feishu-2026-12-28/engine-switch.md) · [Work with multiple Bots](docs/acceptance/bot-computer-feishu-2026-12-28/group-journey.md) (in Chinese)

## 0.9.1 · Verified retest results

Choose **Leader coordinates** in the group header and enable supervised delivery. For an empty project, give the leader the requirements, runtime, interface, examples and permission to create companion files in one message. The leader chooses who does each task.

For supported single-file Node projects, the tester writes independent tests from the original request. After a failure, the leader checks the expected results before sending a confirmed defect back to the developer. The same tester reruns the unchanged suite. Open execution details to check the command and pass count. A text-only plan can trigger one reminder in the same turn. Denied approvals, missing execution records and disputed expectations pause delivery.

Open the members tab in group management to edit the roster and roles. Activity links each request to its run. Saved roles and working instructions remain in effect after memory cleanup.

<details>
<summary>Earlier releases and upgrade notes (0.9.0 to 0.8.0)</summary>

## 0.9.0 · From group setup to delivery

Use **New Bot** or **Create group** at the top of **Bots**. In an ordinary group, **Collaboration** sets the standing rule. **Send to** picks recipients for one message. For development and independent checks, select **Leader coordinates → Supervise delivery** and send the leader [one development request](#create-a-group-and-set-default-replies).

[Release notes and rollback](docs/releases/v0.9.0.md) · [GitHub Release](https://github.com/MJ-CJM/DSH-Bot/releases/tag/v0.9.0) · [npm 0.9.0](https://www.npmjs.com/package/dsh-botgroup/v/0.9.0)

## 0.8.2 Group collaboration and model switching

In a group, try `@Coordinator Can you research this with Analyst?` with your own member names. Once the partner's report is visible in the group, the coordinator can summarize it automatically. Existing approval rules apply. This update also fixes a tool result pairing error that could interrupt older chats after a model switch. See the [upgrade notes in Chinese](docs/releases/v0.8.2.md).

## 0.8.1 restores replies and delegation in older chats

If a memory cleanup warning blocked a chat after upgrading, save pending messages and back up your data before updating the plugin in place. Fully quit and reopen DSH. Keep your Bots and memories. See the [upgrade notes in Chinese](docs/releases/v0.8.1.md).

## New in 0.8.0

See the [0.8.0 release notes in Chinese](docs/releases/v0.8.0.md) for changes since 0.7.10 and verification coverage. Check GitHub Releases and npm for available versions. **Make a full backup before upgrading.** Review [ACP rollback requirements](#upgrade-and-migration) and [what happens to sessions on deletion](#delete-a-bot-or-an-ordinary-group).

</details>

## Feature guide

| What you want to do | Where to start |
| --- | --- |
| Give several Bots one task | [Group collaboration](#group-collaboration) supports up to 16 members in an ordinary group. Members can exchange feedback repeatedly. A leader can assign work, request fixes, arrange retests and give a verdict. |
| Find a delivery or a pending decision | [Tasks and work overview](#tasks-and-work-overview) groups questions, fixes and retests under the original request. Open pending items in the conversation where they started. |
| Work on the same project | [Working directories and files](#working-directories-and-files) give each new Bot and group its own directory. Edit roles, instructions and topic notes. Review facts a model wants to remember. |
| Connect different coding agents | [Engines and permissions](#engines-and-permissions) covers Claude Code, OpenCode, Codex and Antigravity. [Connect more agents through ACP](#add-more-coding-agents-through-acp) using 15 presets or a custom connection. |

## Group collaboration

### Try a red-blue review

1. Open **Bots → Town**, search for `T09` and select **Preview team** on **Red-Blue Adversarial Review**. Check the two sides and the referee, reuse or add Bots, then select **Assemble & Open Group**. The new group starts with the referee as leader and supervision enabled.
2. Use a native DSH model for the leader and enable at least two other members. Under **Send to** below the composer, choose just the leader. You can leave external engines off.
3. Put the round count at the start. Send the following to the leader alone, without attachments.

> Host a 3-round debate on whether stores should let AI approve refunds automatically. Blue proposes a plan and Red challenges it. End with a verdict to accept, accept with conditions or reject the plan.

State the new motion explicitly to keep earlier debates out of the opening. Members speak in group order. Each receives the previous speaker’s actual reply. **Two speakers over three rounds give six speeches.** Progress counts only replies published in order. The opening and verdict are separate. When you request the three choices in the example, the decision includes excerpts from both final speeches. A missing decision or argument leaves the review incomplete. You can see who is speaking, who is next and choose **Stop entire discussion**.

**For an open-ended review**, try the message below instead. The leader can ask the same two speakers for more evidence. The verdict includes excerpts from their latest arguments. If someone only acknowledges the assignment, check the collaboration details for a follow-up or an incomplete review. Progress shows how many members have replied, with no estimated completion percentage.

> Review a proposal to let AI approve refunds. Blue should explain the benefits and pilot scope. Red should test the risks with concrete examples. Ask both sides for more evidence on unresolved issues, then give a verdict with reasons.

### Create a group and set default replies

Open **Bots → Create group**, select at least two Bots, choose a collaboration mode and select **Create group**. Leave the group name blank to use the members’ names. Search appears when more than six Bots are available. Expand **Workspace, roles and starter** to use an existing project or assign roles.

**Groups you create manually** start with one automatic responder and a dedicated workspace shared by the members. **Allow direct replies after tool or memory use** is checked by default. You can clear it before creating the group. Private chats and memory remain separate. Existing groups keep their settings.

**Town teams** use the template’s settings. Five built-in templates assign a leader and enable supervision for new groups. These are T02 Multi-Platform Distributor, T05 Daily Budget Trio, T06 Deep Research & Fact-Check Crew, T09 Red-Blue Adversarial Review and T10 Meeting Action Dispatch Crew. The other five built-in templates pick one member automatically. Custom and imported templates retain their own settings.

Select **Collaboration** at the top of a group chat to change the rule. Click the group name to open **Materials and details**, or open **Manage group**. Both have three tabs, **Members**, **Materials** and **Settings**. Go to **Settings → Default replies**, choose a rule and select **Save default replies**. This affects future messages without a recipient.

| Goal | Setting and behavior |
| --- | --- |
| Have the best match respond first | Choose **Pick one automatically**. Local matching uses group roles, names and descriptions, falling back to the first member. If the group has a leader, change and save the base rule under **Collaboration** first. |
| Have the same member reply | Choose **Fixed member** and select a member. That member can use existing engine and write permissions. |
| Wait for a named recipient | Choose **Only when addressed · Otherwise just post**. Messages without a recipient still appear in the group. |
| Have a leader delegate and summarize | Under **Collaboration**, choose **Leader coordinates**, choose a leader and select **Save collaboration settings**. The leader can answer directly or delegate. |
| Track development, testing and delivery | Enable **Supervise delivery** in the leader settings and use a native DSH model for the leader. The leader can use a task plan, replies and files to decide what happens next. |
| Ask everyone for an initial response | Use `@everyone` once or select **All Bots** under **Send to**. The default limits for ordinary groups are 16 members, 16 initial recipients per message and four running concurrently. Lower host limits still apply. |

**Collaboration** also offers **Round robin**, **Everyone replies** and **Require a recipient**. In Round robin, **Send** asks the next member. **Start a round (all)** asks each member in turn about the same message. Everyone replies lets members work in parallel and shows each reply as it arrives. The last option requires a recipient before you can send. Saved default replies take precedence over the base rule. If prompted, choose **Follow collaboration mode** under **Default replies** and save it to apply the new rule.

**Send to applies to one message. Everyone in the group can still read it.** Below the composer, select a member, **Choose several…** or **All Bots**. You can also use an @mention. Choose **Group default** to clear a temporary selection. Picking recipients grants no new file access.

**Want two members to review the same answer?**

1. In an ordinary group, choose **Reply** on a completed Bot answer. If you type the request yourself, reply to the original message first.
2. Open **Send to → Choose several…** and select two members. Choose **2 separate replies** for independent responses. For a joint review, check the **Reviewing** preview and select who should summarize.
3. Picking a reviewer only fills a draft. Check the quoted answer and assignments, then press **Send**. If you edit the request and the two roles no longer match, sending pauses. Restore the original request, or choose **Keep draft and clear review selection** and check who will receive your message.

**Local matching only decides who goes first.** DSH members with the group messaging tool can ask the same peer for input and review repeatedly.

**Give the leader a development request.** In an ordinary group with task records enabled, choose **Leader coordinates** and turn on **Supervise delivery**. Use a native DSH leader and at least two other available native members. Check the group directory and write access. Pick just the leader under **Send to** and describe the desired behavior.

> Implement a meeting room schedule module `slots.cjs` in an empty project. Callers use `const merge = require('./slots.cjs')`. Each interval in the unsorted list is a pair of integer minutes [start, end), including the start and excluding the end. Merge overlapping or adjacent intervals and return them in ascending order by start. Preserve the input. Return an empty list for empty input and throw RangeError when start is greater than or equal to end. You may create supporting files.

The leader can assign development and testing to different members. Once the tester publishes a reproducible failure in the group, the leader can send it back to the original developer and have the same tester rerun the checks. In this empty project, the tester can create `slots.test.cjs` and then run it with read-only access. An existing file with that name stays intact. Without permission to create supporting files, independent checks stay read-only. Review the commands, results and expected values against your requirements.

There is no need to keep typing “continue” during normal execution. Approvals, missing permissions or inputs, unknown outcomes, execution limits and manual stops can pause or end work. Check execution details before repeating an operation.

<details>
<summary>Task plans, independent review and text handoffs</summary>

- **Task plans** can specify owners, dependencies, required files and acceptance criteria. Independent steps can run in parallel. Blocked prerequisites, missing files or changed deliveries prevent downstream steps from using stale results. For independent review, a DSH member other than the owner or leader checks the current revision and provides evidence.
- **Supervision and limits.** The leader can check early on failure, a reported blocker or inactivity. By default, 180 seconds without a new execution event can trigger one notice while the original task keeps running. Set `groupLeaderStallNoticeMs` to `0` to disable it. For a fixed debate, `groupMaxContinuations` (default 32) must cover the number of rounds times the number of speakers plus one verdict.
- **Text handoffs** allow a single responder to send a reply made up entirely of assignment lines such as `@PPT Bot: Prepare three slides`, one per recipient. Recipients can pass work on. Each member receives at most one text handoff and the first responder summarizes. Casual mentions, quotes, code, ambiguous names and nonmembers do not trigger assignments. Rounds, broadcasts, attachments and supervised tasks have their own rules.

</details>

<details>
<summary>Membership, team recipes, guest questions and private replies</summary>

- **Members → Edit members & roles** lets you add, remove and reorder members and assign roles. Confirm the scope of group history when adding members. Membership changes reset direct replies and guest permissions. Manage direct replies under **Members**, or select **Activity** there to see execution history.
- **Materials** lists results and shared inputs. **Settings → Collaboration** saves the base rule, leader, playbook and starter prompt together. The playbook guides work after pickup. User instructions and permissions take priority.
- **Settings → Team recipes** lets you preview, save, import or export preferences, or save the team to **My Town**. Review the role mapping and confirm membership changes first. Recipes exclude chats, memories, credentials and execution grants. New members see only records authorized for the current audience.
- **Group tools** use each member’s search, file, Shell and MCP settings with native approval and sandbox rules. New ordinary groups allow initial members to reply directly after using tools or memory. Turn off direct replies for a member to review sensitive results above the composer. Select replies to send once or choose **Send and always allow in this group**. New arrivals wait for the next batch.
- **Guest questions.** The @ menu lists group members and `@everyone`. To ask a nonmember, write “Ask Jarvis which migration tasks are still open.” You can also ask a group member to check with Jarvis and report back. Edit quoted excerpts before sending. Expand the relay or select delivery markers to inspect the text you can access.
- **Guest permissions.** Shared material is the default. Confirm both the handoff and the return of private material. You can authorize the same route for future questions after reviewing recipients, with a separate choice for private memory. Revoke access under **Members**. Membership changes reset it. Earlier pending requests still need approval.
- **Group notes.** Write “Just note this down: …”, use the memory-only option under `+`, or quote a message and write “Just note this down”. Members save private memories individually. The group sees only the status.

You can expand or collapse each question and reply. In multi-member rounds, long replies start as a single line. Short replies and individually addressed answers start open. After a joint review, the summary stays open. Select **View the original check** to read the other reviewer’s report. Failed, interrupted or blocked replies start open. Once two Bot replies have arrived, you can expand or collapse all replies in that round.

</details>

## Tasks and work overview

- Select **Tasks** in a group to open **Task history**. Recent tasks appear first. Choose **Load earlier tasks** for another page. Search also checks older tasks you can access. Task numbers stay the same as you load more. Select an ordinary task to jump back to the original message. The right-hand scale jumps to individual user messages.
- In groups with a leader, users with management access can review follow-ups, revisions and retests under the original request, merge, move or split tasks, or mark them as casual chat. Execution details show assignments, models, duration, tokens, tools and approvals, including gaps in usage data.
- **Bots → Inbox** collects pending decisions. Open **Overview → Tasks & messages** for a Bot to see running, queued, approval, review and failed items. Filter by source and return to the original chat.
- **In a direct chat**, type `Team overview` or `What model is Chief using?` for a private local status card. Compare the configured model with the one last used. **Request report** prepares a draft for review.

<details>
<summary>Form a team from a direct chat, add materials or follow a task</summary>

Enable Supergroup under **Bots → My Bots → Automatic collaboration**. It forms a team of up to six existing Bots around a task using native DSH subtasks, models, tools and approvals. Members can ask other experts for help. Results return to the original chat. Inspect members, progress, usage and public results, add input or stop work. Shared inputs are task text, selected materials and authorized results.

### Add missing materials or connections, then continue the same work

Open **Resources** for a Bot or **Materials** for a group to check the original task and authorized readers, then select text files within the stated limits. When a connection blocks a task, open its connection and credential settings from that work. **A ready connection still requires an explicit continuation**. Saving configuration does not automatically replay the task.

Check existing actions before continuing if the outcome is unknown. Opening a card grants no approval and does not replay the task.

### Optional, unscheduled follow-up

Under **Team**, open **Overview → Tasks & messages** for a Bot or **Members → Activity** for a group, then choose **Turn on follow-up**. Viewing and refreshing locally makes no model requests and requires no GitHub account or external credentials. Following and executing work are separately authorized.

Local reminders apply to the selected Bot or group. A shared CI source requires a host configured for global suggestions. New CI inspection rules start off with an editable limit of 12,288 tokens per task. Host instructions and the reply reservation count toward it. Existing grants and daily limits stay unchanged.

Supported task cards offer **Follow this task**, prefilling the name, available condition and an editable deadline. Observe completion of a native subtask or the next GitHub CI result from an already configured source, or register an item with a manual completion condition. **Edit or cancel before saving. Opening the form creates no watch.** A matching result becomes a review card without automatically starting a model or repeating the task.

Registration through a personal Bot chat uses native tool approval. A group-chat proposal takes effect only after explicit confirmation. Stop an item or pause observation for its Bot/group. Follow-up needs a running local DSH Host. Ordinary schedules continue to use native DSH facilities.

Native background tasks, result review, schedules, Bot messages, document snapshot analysis and working method evaluation remain available through task or management views.

</details>

## Working directories and files

**Bots in the sidebar** On DSH `0.4.0-rc.1` and `0.4.0-rc.2`, open **Workspaces → Bots** to go straight to a Bot chat or a group. Each group keeps its directory, files and permissions. Upgrades consolidate group entries when their origin can be verified. Existing projects, renamed workspaces, ordinary conversations and manually moved sessions stay in place. Older hosts that require matching session and workspace directories keep separate entries.

New Bots and groups each get their own working directory. Members of a group work in its directory. You can also select an existing project when creating a group. Changing a Bot’s default affects new or reset sessions. Existing sessions keep their paths.

**Folder and model** starts collapsed below the group composer. Select the current folder name next to the folder icon to change the working directory, set the **Group default model** or choose **Per-Bot models**. Enter `/model` to open the model menu directly. Changing folders grants no new write access.

**Switching folders in a Bot chat grants no new write access.** Check the current directory, original workspace and sandbox permissions. When the host supports an additional grant and the folder needs one, select **Review write access**, verify the full path and scope, then choose **Allow writing here**. This grant covers the main conversation and its subtasks using the same directory. It can be restored on reopening the chat. Switching to another folder ends this grant. Selecting the same path again leaves it in place. Existing sandbox permissions still apply. On Windows the extra grant applies only to file tools.

Open a Bot under **Bots → My Bots**. Use **Overview** for tasks, messages and conversation history, **Resources** for files, memory and skills, and **Settings** for its role and model. If someone edits the same field, compare the saved value and your draft, choose which to keep, then save. Manage the following under **Resources → Files**.

| Files | What you can do |
| --- | --- |
| `SOUL.md` and `AGENTS.md` | Edit the role and custom working instructions. Conflicts preserve the draft. Saved edits apply on the next native DSH chat turn. Review and reauthorize external engines separately. |
| `CLAUDE.md` and `bot.json` | Inspect the generated instruction reference and configuration snapshot. Generated sections are read-only. |
| `MEMORY.md` and topic notes | Browse the index. Create, search, rename and archive notes. Register selected notes as private Bot memories. |

### Review a fact saved by a model

When the model saves a private memory with `kind=fact`, it stays under review, even when pinned. Open **Private candidates & history** in the Bot’s memory settings and switch to the candidates tab. Choose **Review privately** to check the text, tags and pin status before confirming for this Bot only. Workspace exports and memory graph copies omit these facts until confirmation. Sharing with other Bots requires a separate decision.

### Trace and review memory changes

Each Bot has independent memory. Open **Recent memory changes** in its memory page to inspect sources, timestamps and before/after differences. For an eligible historical version, explicitly choose **Restore as new revision**. This cannot revive forgotten, revoked or currently inaccessible content.

With the Bot's memory enabled, use **Memory → Group work this Bot joined** to find work it actually participated in and can still access, and open its source. **Ask in direct chat** in a group member's menu prepares a referenced draft for you to send. Finding group work does not automatically save it as long-term memory, and private memories are not automatically shared.

Preview affected Bots, sessions, external conversations and delegated tasks before forgetting. The interface reports deactivation and copy removal separately. Copies stay in place when a session is busy or older records lack reliable source information.

## Engines and permissions

Choose Claude Code, OpenCode, Codex or Antigravity for individual Bots. You can keep a native DSH model as group leader. External engines are disabled by default. **Back up everything before using ACP for the first time.** See [Upgrade and migration](#upgrade-and-migration).

1. Open **Bots → Advanced settings → Execution engine → Enable external engines**. The switch covers all Bots in the current DSH profile. Finish active external work before switching it off. Settings and history stay in place.
2. Check CLI versions in **Setup guide**. After installation or sign-in, select **Detect again**. Choose and authorize an engine in each Bot’s direct chat. Switch, follow up, stop or inspect usage in the same conversation. For a single coding task, choose an executor that supports dispatch and check the task, directory and permissions. The main chat keeps its engine. A temporary read-only grant covers forwarding your exact words. Rewriting or editing files requires confirmation.
3. Review the role, instructions, history and memories under **Context**. Preview the materials supported by the engine before sharing. A one-turn grant closes its thread after that turn. Changing the selection cannot recall material already sent. When switching back to DSH, select only the exchanges you want to quote. On supported hosts, hover over the compact quote to review the text or click × to remove it. Older hosts insert plain text. Switching sends nothing.
4. **Authorize ordinary groups separately.** They follow each member’s engine by default. Explicit group or member model overrides use DSH. Group threads do not automatically import private chats or memories. To involve external teammates, choose one responder, draft the task and click **@ External team**. Review each recipient before sending. **All external participants are read-only for this turn.** Check execution details for actual deliveries and results.

### Built-in connections for coding agents

Direct local integration requires an **Apple silicon Mac** with DSH subagent `0.3.0-rc.2`, `0.3.0-rc.3`, `0.3.0-rc.4`, `0.3.0-rc.5`, `0.4.0-rc.1` or `0.4.0-rc.2`. Availability depends on program, account, model and permission checks. Program detection makes no model requests. External services may charge for use.

| Engine | Availability |
| --- | --- |
| Codex | Verified local program or supported official extension. Dispatch through the official DSH subagent requires separate extension and permission checks. |
| Claude Code | Automated use needs API configuration. The local `ANTHROPIC_API_KEY` setting is supported. Subscription sign-in is for the official CLI only. |
| OpenCode | Reuse supported local settings. Verify the account and model for a direct chat or a separately authorized group. |
| Antigravity | Select a model and reasoning level in direct chats and ordinary groups. Single-task dispatch and custom gateways are unavailable. |

<details>
<summary>Antigravity sign-in and troubleshooting</summary>

Antigravity accepts `agy` 1.6.0 or 1.6.1 only after file permissions and SHA-256 verification pass. Check Google sign-in with `agy login --status` or sign in with `agy login`. A configured `GEMINI_API_KEY` or `DSH_BOT_ANTIGRAVITY_API_KEY` takes priority. Keep keys out of chats.

If unavailable after an account change or restart, open **Execution engine → Manage engines → Antigravity → Check sign-in and models**. The CLI checks the account online and retrieves models without sending chat content. Once **Ready**, review the recipients in the group again. Check inference permissions and quota separately.

</details>

### Add more coding agents through ACP

In a Bot’s direct chat, open **Execution engine → Manage engines → Add engine**. For local programs that support the Agent Client Protocol (ACP), choose **Common engines** or **Custom local ACP**. The 15 presets supply launch settings. Available features depend on connection and chat tests.

| Connection | What it supports |
| --- | --- |
| Qwen Code `0.29.8` and Goose `1.63.0` | After the offline check, select **Review CLI profile**, verify the provider and model, then choose **Connect and test**. Verified connections support text chats and separately authorized ordinary groups. They have no project file or dispatch access. |
| Other 13 presets | Auggie, Cline, CodeBuddy, Cursor Agent, DevEco Code, Droid, Gemini CLI, GitHub Copilot, Kilo Code, Kimi Code, Kiro CLI, MiMo and Qoder CN. Find local installations and try isolated text conversations. |
| Custom local ACP | Enter a display name, absolute program path and one argument per line. Omit secrets and shell commands. The program must be a supported standalone Apple silicon executable. |

**On first use**, select **Find installation** or supply a path. Verify that you trust the program, select **Check connection** and follow the **Test two turns** prompt. The offline test sends a random code and one follow-up. Use **Test role and instruction support** to enable optional sharing for a direct chat turn. Repeat this check after restarting.

Isolated connections have no network, group, project, history, memory or dispatch access. Online tests for Qwen Code and Goose require separate confirmation and send two test messages to the chosen service. Charges may apply.

### File access and persistent Codex permissions

Single-task dispatch depends on the host version, verified official integration and Bot permissions. For engines that support project edits, check the allowed files and access for the turn. Only Codex offers the persistent group grant described below.

1. Choose one Codex member under **Send to**. **Click Codex · Read only even with an empty composer.** In a draft you can also mention just that member.
2. If the Bot and directory permit edits, keep read-only access, allow changes for the next turn or choose **Always allow changes in this directory**. Select **Save access**. The draft stays unsent.
3. **Codex · Can edit** indicates persistent access. The group remembers the grant and instruction selection for that member, account and directory after reopening. Multi-member replies, rounds and **@ External team** do not inherit it. Click again to return to read-only or revoke access. Completed edits stay on disk.

Recheck access after an account, directory or engine change. When upgrading DSH from rc.3 to rc.4 or from rc.4 to rc.5 with the same local Codex program and model, verify the account here and reauthorize the group. Direct chat settings stay unchanged. If a disconnect leaves edits uncertain, inspect the process and project changes before releasing the directory.

<details>
<summary>Advanced settings for Bot skills, dispatch and HarmonyOS builds</summary>

- `selfSkillBotIds` enables isolated skills and pre-execution knowledge checks for selected Bots. It defaults to an empty list and is independent of group supervision. Validate and enable drafts before use. Task details explain skill selection, skips and fallback.
- `supergroup.leaderDispatch` allows explicit assignments or leader selection from an approved list. Separately configure `supergroup.leaderWorkspace` for task-directory file access without general Shell permission.
- `supergroup.leaderHarmony` supports Hvigor debug HAP builds in an isolated macOS project copy. Device checks require an explicit request and a matching preset. Release signing and publishing are outside its scope.

See [configuration and API notes](docs/dsh-api-notes.md).

</details>

## Meet Chief, Sidekick and Tally

On a fresh installation, open **Bots → My Bots** to meet your three teammates.

- **Recent conversations** opens an existing chat when you select a row. Use **New Bot** or **Create group** in the header.
- **Inbox** collects decisions that need your attention and links back to the original work.
- Open **My Bots**, **Groups** or **Town** directly in the navigation bar. Choose **Settings** beside a Bot to edit it. Select a Bot or group to see its details, or select **Chat** on the right to enter the conversation.

For a **New Bot**, enter a name. The **Role** field is optional. Select the model, workspace or memory setting below the role to change it directly. Find tools under **More settings**, or start with **Town templates**. **Create only** saves the Bot. **Create and chat** also opens the conversation. Neither option calls a model. In an empty chat, **Insert example** fills a draft. Choose **Generate introduction (uses model credits)** to request an introduction.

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

   ![Sidekick’s translation and three headlines delivered in Chief’s chat](docs/screenshots/v091/en-handoff.png)

3. Select **View usage for this task** on the receipt, or open **Tally** and ask “How many tokens did this task use?” If more than one task matches, include its task ID. In a group that includes Tally, reply to the message you want to check and type `@Tally How many tokens did this turn use?`

   ![Tally’s report for the same task showing the token breakdown and whether charges were reported](docs/screenshots/v091/en-tally.png)

These screenshots come from an isolated DSH profile with a scripted model. The numbers illustrate a single task. Tally reports the available measurements and identifies missing usage or provider charges.

**Upgrading an existing installation?** Your Bots, conversations and memories stay in place. The top of **My Bots** lists any default teammates you're missing. Click **Add missing teammates** to add them in one step, or open "Give an existing Bot one of these roles" to hand a role such as Chief to a Bot you already have.

### Browse Bot & Group Town for one-click Bots and teams

Open **Bots → Town** to search 126 offline cards across 10 districts, including 116 individual Bots and 10 teams. Thanks to 麦当 mdldm for permission to adapt cards from [Grok Bot Town](https://www.mdldm.club/grok-bots).

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/v091/en-town.png">
  <img src="docs/screenshots/v091/en-town-team.gif" alt="Find T05, reuse three existing Bots, open the group and fill in the starter as a draft">
</picture>

[Open the GIF · Assemble a team from a Town template (13 seconds)](docs/screenshots/v091/en-town-team.gif)

- **Add a Bot.** Search for `L02`, choose **Preview role** on **Fridge Recipe Planner**, fill in dietary preferences and select **Install Only** or **Install & Open Chat**.
- **Assemble a group.** Search for `T05` and select **Preview team** on **Daily Budget Trio**. Review matches for Chief, Sidekick and Tally, fill missing roles, check the workspace and direct posting permissions, then choose **Assemble & Open Group**. Reused Bots keep their settings. The starter prompt stays unsent. Templates do not enable schedules or external connections.
- **Talk to a member.** After assembly, select **Chat** for that member under **My Bots** and send the first message directly. Selecting a starter prompt fills a draft for you to send.
- **Reuse a team.** **My Town** lists installed Bots and groups. Save your own Bot or ordinary group as a template. Export custom cards to JSON or preview additions and replacements before importing. Imports skip built-in cards. Templates omit chat history, private memories, credentials and execution grants.

Send this to **Fridge Recipe Planner**. Check that the recipes respect your saved preferences and the shopping list excludes ingredients you already have.

> I have eggs, tomatoes, tofu and scallions. What three dishes can I make in 30 minutes for three people? Put the steps in cooking order and list anything I need to buy separately.

<details>
<summary>See stills of Town, role setup, team assembly and My Town</summary>

![Town with district filters, search and featured Bots and teams](docs/screenshots/v091/en-town.png)

![L02 Fridge Recipe Planner with food preferences and kitchen tools](docs/screenshots/v091/en-install-bot.png)

![T05 Daily Budget Trio matching Chief, Sidekick and Tally to existing Bots](docs/screenshots/v091/en-assemble-team.png)

![My Town with the three default Bots, the recipe Bot and the new group](docs/screenshots/v091/en-my-town.png)

</details>

Chat requires an available model and may incur charges. Follow-up and automatic collaboration have separate settings. Opening Bots enables neither.

## Installation and compatibility

The npm package is [`dsh-botgroup`](https://www.npmjs.com/package/dsh-botgroup). The plugin ID and data directory remain `dsh-bot`. Use the official web-app with a single copy of the plugin. The development baseline is DSH `0.2.1-rc.2`. The manifest declares `>=0.2.1-rc.2 <0.3.0 || 0.4.0-rc.1 || 0.4.0-rc.2`. Prereleases are subject to host installer checks. The added versions are `0.4.0-rc.1` and `0.4.0-rc.2`. It does not cover other 0.4 releases or stable 0.3.

### Install or upgrade

For npm installs, specify `dsh-botgroup@0.10.1`. Just after a release, DSH may still select the previous version if you enter only the package name. The steps below use the prebuilt GitHub archive.

1. **Back up first.** Before upgrading, finish tasks, save drafts, note queued messages and quit all clients and Hosts using the profile. Back up the plugin and dependencies, complete DSH profile and data, sessions, memories, custom storage, external projects and any Bot computer volumes.
2. **Check versions.** Read the compatibility notes on [GitHub Releases](https://github.com/MJ-CJM/DSH-Bot/releases). Download the prebuilt plugin and its checksum file from the same release. Skip the source archives. The community listing may update later.
3. **Install the plugin.** Use **Plugins → Add plugin → Install third-party plugin** to select the verified tgz. Enable it as prompted, fully quit DSH and reopen it. Keep your existing storage path, Bots, groups and data.
4. **Check the upgrade.** Verify the version, existing chats, members, working directories, memories and reply settings. Send a test message. External connections, paid execution and sharing still require separate authorization.

| Download | Checksum from the same release | macOS verification |
| --- | --- | --- |
| Versioned, e.g. `dsh-botgroup-0.10.1.tgz` | `SHA256SUMS` | `shasum -a 256 -c SHA256SUMS` |
| Fixed name `dsh-bot.tgz` | `dsh-bot.tgz.sha256` | `shasum -a 256 -c dsh-bot.tgz.sha256` |

### Upgrade and migration

**ACP rollback.** Selecting ACP for the first time writes `acp-fence`. Older plugins may be unable to open that storage. Keep the marker even after disabling ACP. Before rolling back, stop DSH and separately save the complete upgraded state. Restore the plugin, dependencies, profile and data from the same pre-upgrade backup. If the profile has changed, review the differences and migrate them selectively. New history will not merge automatically. Project files stay as edited.

<details>
<summary>Moving from the old package name or a replacement web-app</summary>

Migrate the legacy `dsh-bot-web-app` to the official web-app in a staged copy, keeping current settings and data. Enable only one web-app. No extra Client adapters or Bot-mode switch are required.

For the old `dsh-bot` package, stop the Host, make a backup, remove the old package in native plugin management and install `dsh-botgroup`. Before restarting, inspect the profile’s `cordis.patch.yml`. If the `id: dsh-bot` override includes `name: dsh-bot`, change only that field to `name: dsh-botgroup`. Keep id, config and dataDir. Leave an absent name absent. Check custom includes and templates for old references and keep only one dependency and bundle. See the [migration notes](https://github.com/MJ-CJM/DSH-Bot/releases/tag/v0.6.7).

</details>

### Delete a Bot or an ordinary group

Stop active work or wait for it to finish. Back up any data you want to keep.

- Deleting a Bot keeps its native DSH main session, memory and private files by default. You can select each for removal separately. You may be unable to continue a retained session. **Also delete this Bot’s native DSH main session** applies only to the session uniquely bound to that Bot’s identity. Names are never used to find a match.
- **Delete group** also removes the ordinary group’s native main session. Member Bots, private chats, private memories and work subsessions remain. Choose **Archive group** to keep the entire group.

Removal requires a local JSONL v4 main session with verifiable ownership on macOS or Linux, including zstd-compressed sessions. Windows session removal is unavailable. Busy sessions are checked again on release or restart. Unverified data stays in place. Recheck the group and native session lists after restarting.

Removed sessions go to `$DSH_HOME/dsh-bot-session-recovery/`. Protect these potentially sensitive copies. There is no automatic purge or one-click restore. A main session alone cannot restore the full Bot, group or project files.

## Validation and limits

- [0.10.1 desktop checks](docs/acceptance/bot-computer-feishu-2026-12-28/release-0.10.1.md) covered bringing selected Codex turns back to DSH, two-way Feishu conversations, three-Bot groups and reuse of installed tools. The existing app and grants stayed in place. We fully restarted DSH after both installations.
- [0.10.0 desktop checks](docs/acceptance/bot-computer-feishu-2026-12-28/desktop-rc2.md) on macOS with DSH `0.4.0-rc.2` covered Codex reuse, replies across Feishu and DSH, Docker tasks and 14 dispatches in groups of three and five Bots. We used one live Feishu app and a test adapter for the second. We did not test live Claude Code login or a Windows desktop upgrade.
- [0.9.1 live checks (in Chinese)](docs/releases/v0.9.1.md#091-验证范围) ran on macOS with DSH `0.4.0-rc.1`. With DeepSeek-V4.1-Flash for every member, the five projects started in empty directories and passed all 57 tests on their first runs. We also checked 1,456 parking fee inputs on each of Node.js 22 and 26.
- When the developer used Qwen3.5-9B, one of three trials delivered. One failed and one was cancelled. Results depend on the model and tool permissions.

- Development builds of 0.8.0 on DSH Desktop `0.3.0-rc.4` on Apple silicon were used to check Town direct chats, repeated group handoffs, a three-round debate with a verdict, open-ended review with revisions, development fixes and retests, and main session removal.
- Isolated upgrade and rollback checks used simulated models and offline ACP. CI covers builds and automated checks across three platforms. See the [0.8.0 release notes in Chinese](docs/releases/v0.8.0.md) for exact desktop and engine coverage.
- Tasks and follow-up need a running local Host. Cloud hosting, continued execution after exit and system or mobile push are unavailable. Uncertain outcomes are never replayed automatically.

## Updates and feedback

[Releases](https://github.com/MJ-CJM/DSH-Bot/releases) · [Report an issue](https://github.com/MJ-CJM/DSH-Bot/issues) · [Security feedback](SECURITY.md)

Include DSH/plugin versions, reproduction steps and redacted screenshots or errors. Do not post keys, private conversations or full profiles.

MIT · Copyright © 2026 MJ-CJM. Third-party notices ship with the package.

## Local development

Requires Git, Node.js `^22.19.0 || >=24.0.0` and pnpm `11.28.5`. Use the repository wrappers without installing tools globally.

```sh
scripts/pnpm install --frozen-lockfile
scripts/pnpm check
scripts/pnpm check:docs
scripts/pnpm pack:plugin
```

Run Host checks from the repository root in the isolated directory.

```sh
DSH_HOME="$PWD/.dsh-dev" scripts/dev-profile.sh
# For another compatible 0.2.x CLI, explicitly select compatibility checking and record its version
DSH_HOME="$PWD/.dsh-dev" scripts/dev-profile.sh --compatible
```

`check` checks current source. Use `scripts/pnpm test:release` for old-package upgrade regression. Prerequisites are in [Contributing](CONTRIBUTING.md). `dev-profile.sh` verifies installation and dump-config only. It does not start a Host or supply Bot-mode adapters. Full Host/browser validation needs a matching environment and must run serially. Preserve existing data and evidence in `.dsh-dev`.

Read [Contributing](CONTRIBUTING.md) before submitting changes, and [Security](SECURITY.md) for sensitive reports.
