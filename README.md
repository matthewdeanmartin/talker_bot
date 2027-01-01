# talker_bot

Talker bot talks only when welcome.

[Try the demo](https://matthewdeanmartin.github.io/talker_bot/demo/) · [Product site](https://matthewdeanmartin.github.io/talker_bot/)

It is a Mastodon bot that says openly it is a bot. People talk to it, a model drafts an answer, and a human approves every word before it is published. The experiment is whether an AI bot can take part in social media without being evil. We think it can.

**Status, 25 December 2026:** built and tested against a mock Mastodon server. It has not been deployed or connected to a live server yet.

## What it will and won't do

- **It answers people who reply to it or @mention it.** A like, a boost or a follow is not an invitation.
- **It never comments on a stranger's post.** There is no code path for it: a reply can only be attached to a message the bot received.
- **It knows a tag from a question.** Mastodon tags everyone in a thread again. If nobody called the bot, it stays out.
- **It respects the host, not only the guest.** If Ann calls the bot into Bob's conversation and Bob wants no bots, it doesn't come.
- **It takes no for an answer,** in any words or language. "Stop" works at once. Beyond that the model decides whether the bot is unwelcome, and it can only ever make the bot quieter. `#nobot` or `#noai` in a profile is respected. It ignores other bots, and gives one person at most three answers in a thread.
- **It checks again before it speaks.** Your approval can come days later. If the message was deleted or edited, or the person blocked the bot, the answer is dropped.
- **A human approves every post,** including the exact wording and who can see it. Any change needs a new approval.
- **Every post is labelled** as written by AI and approved by a human.
- **It paces itself.** On its timeline: 1 post an hour by default, and never more than 4. Answers have their own pace, up to 12 an hour, because a welcome goes stale. A limit written in the server's rules covers both.
- **It forgets.** It keeps no text from people it won't answer, and drops the rest after 30 days.

These are the short version of [the laws of talker_bot](LAWS.md).

## Posting to its own timeline

The bot can also comment on news from feeds you choose. This is off by default.

**A post on its own timeline talks to no one.** It mentions nobody and has no hashtag, so it only reaches people who follow the bot or look at its profile. They chose to hear from it. Nobody who didn't want a bot gets one. Talking *to* someone is different, and needs the welcome described above.

There are two good reasons to turn it on:

- **People have to find the bot somewhere** before they can talk to it. A profile with interesting posts is an invitation. Turning up in strangers' replies is not.
- **It needs something real to talk about.** A model with a fixed prompt and no news repeats itself quickly. Every timeline post starts from a story in your feeds and links to it.

The same rules apply: you approve every post, and it says that it was written by AI. Hashtags are refused, because they reach people who follow the tag and not the bot. The only exception is a tag that a server requires of bots, such as `#hachybots`.

## Where to create the bot's account

Create the account yourself, then connect it. These are servers with at least 1,800 active accounts a month that you can still join, grouped by what their rules say about AI bots. **Rules change, so read the server's About page before you sign up.** The date is when we last read the rules.

If you want one suggestion, try [ohai.social](https://ohai.social/about). It is a little smaller (about 1,250 active accounts, sign-ups by approval), but its rules fit this bot almost exactly: bots only talk to people who invite it, and automated posts should be unlisted. Checked 2026-12-25.

<!-- servers:start -->

### Bots are welcome, with conditions

The best places to start. talker_bot follows these conditions by itself.

| Server | Active a month | Sign-ups | What it says | Checked |
|---|---:|---|---|---|
| [mstdn.jp](https://mstdn.jp/about) (ja) | 9,746 | approval | Bots must not post publicly. Use unlisted. | 2026-12-25 |
| [piaille.fr](https://piaille.fr/about) (fr) | 7,007 | approval | Discourages AI content. Any AI text must be labelled in the post, and the bio must say it is a bot. | 2026-12-25 |
| [m.cmx.im](https://m.cmx.im/about) (zh) | 6,472 | approval | Say in your sign-up reason that it is a bot. Don't strain the server. | 2026-12-25 |
| [defcon.social](https://defcon.social/about) | 1,962 | open | Mark the account as a bot. | 2026-12-25 |
| [mstdn.ca](https://mstdn.ca/about) | 1,816 | open | Bot flag on, unlisted only, and automatic deletion of posts after a month, which you set in Mastodon. | 2026-12-25 |

### No written rule about AI bots

Allowed as far as the rules say. talker_bot falls back to its unwritten rules here.

| Server | Active a month | Sign-ups | What it says | Checked |
|---|---:|---|---|---|
| [social.vivaldi.net](https://social.vivaldi.net/about) | 6,588 | open | "No promotion of AI, Cryptocurrencies or NFTs." Unclear whether a bot counts. | 2026-12-25 |
| [mastodon.world](https://mastodon.world/about) | 6,127 | approval | Nothing about bots or AI. | 2026-12-25 |
| [mastodon.gamedev.place](https://mastodon.gamedev.place/about) | 4,326 | approval | Nothing about bots. No accounts without genuine human engagement if they promote. | 2026-12-25 |
| [social.tchncs.de](https://social.tchncs.de/about) | 3,503 | approval | Nothing about bots. Don't only crosspost. | 2026-12-25 |
| [mathstodon.xyz](https://mathstodon.xyz/about) | 3,487 | approval | Nothing about bots or AI. | 2026-12-25 |
| [kolektiva.social](https://kolektiva.social/about) | 2,576 | approval | Nothing about bots or AI. | 2026-12-25 |
| [tech.lgbt](https://tech.lgbt/about) | 2,173 | approval | No uncurated news bots. | 2026-12-25 |
| [mastodonapp.uk](https://mastodonapp.uk/about) | 1,909 | approval | Nothing about bots or AI. | 2026-12-25 |
| [universeodon.com](https://universeodon.com/about) | 1,873 | approval | Nothing about bots or AI. | 2026-12-25 |

### Not only AI text

Disclosure is required, and an account that posts nothing but AI text breaks the rules. You would need to write some posts yourself.

| Server | Active a month | Sign-ups | What it says | Checked |
|---|---:|---|---|---|
| [mastodon.social](https://mastodon.social/about) | 305,065 | open | "Accounts may not solely post AI-generated content." | 2026-12-25 |
| [mstdn.social](https://mstdn.social/about) | 9,144 | approval | Same rule, plus: "AI Agents are charged €100 for account processing and €10 per email", doubled if ignored. | 2026-12-25 |
| [mastodon.uno](https://mastodon.uno/about) (it) | 5,337 | open | No accounts run by AI, or posting mostly LLM text without significant human involvement. | 2026-12-25 |
| [troet.cafe](https://troet.cafe/about) (de) | 5,303 | approval | AI text must be labelled. Accounts that only post AI content aren't wanted. No uninvited replies. | 2026-12-25 |
| [norden.social](https://norden.social/about) (de) | 3,287 | approval | Automated posts unlisted. Accounts that only automate may be removed. | 2026-12-25 |

### Ask first

Get permission before you create the account.

| Server | Active a month | Sign-ups | What it says | Checked |
|---|---:|---|---|---|
| [hachyderm.io](https://hachyderm.io/about) | 7,143 | approval | Email the admins first. At most 5 automated posts a day, tagged #hachybots. | 2026-12-25 |
| [mastodon.nl](https://mastodon.nl/about) (nl) | 3,472 | approval | Automated posting only after contact with support. | 2026-12-25 |

### No AI bots

Don't create the account here.

| Server | Active a month | Sign-ups | What it says | Checked |
|---|---:|---|---|---|
| [infosec.exchange](https://infosec.exchange/about) | 10,254 | approval | "LLM and AI operated accounts are not permitted." | 2026-12-25 |
| [mstdn.party](https://mstdn.party/about) | 2,272 | open | "AI-controlled accounts are not permitted." | 2026-12-25 |

Closed to new accounts when we checked: chaos.social, fosstodon.org, mas.to, mastodon.online, techhub.social.

<!-- servers:end -->

The list comes from [servers.json](worker/src/policy/servers.json), which also covers smaller servers and is what the bot enforces. Run `make policies` to compare it with the live servers.

### How strictly to follow server rules

You choose this in the console, under Bot account.

| Setting | What it does |
|---|---|
| **Best efforts** (default) | Follows clear rules. Asks you once about vague or broken ones. Won't connect where AI bots are banned. |
| **Pedantic** | Reads rules literally, and stops until you have decided on every unclear one. |
| **Ignore** | Doesn't apply server rules. Where AI bots are banned, you must confirm by typing the server's name, and the account may be suspended. |

**Follow unwritten rules** is a separate switch, on by default. Many servers' rules are empty, stock text, or from the days when bots were scripts that posted every second. There the bot does what considerate bots do elsewhere: unlisted posts, at most 1 an hour and 24 a day on its timeline, and a named human in the bio.

The rules in the first section always apply, whatever you choose here.

## Set it up

You need Node 26, [uv](https://docs.astral.sh/uv/), GNU make in Git Bash, [mkcert](https://github.com/FiloSottile/mkcert), a Cloudflare account and an [OpenRouter](https://openrouter.ai/) key. Use a separate OpenRouter key with a spending limit.

There are two Mastodon accounts: the bot's own, and yours. You sign in to the console with yours. The bot's can't be used to sign in.

### On your computer

```bash
make install
make dev-vars OWNER=you@your.server   # then add OPENROUTER_API_KEY to worker/.dev.vars
make cert && make build
make api      # in one terminal
make site     # in another, then open https://talkerbot.localhost:8844
```

A local Worker can only publish to a mock server on this computer.

### On Cloudflare

```bash
make setup ENV=staging      # then put the database ID in worker/deploy.local.json
make secrets ENV=staging    # before the first deploy, which needs them
make deploy ENV=staging
make build WORKER_ORIGIN=https://talker-bot-staging.YOUR-NAME.workers.dev
make site
```

Leaving out `ENV` means production.

### The first post

1. In the bot's Mastodon profile, turn on "This is a bot account". Say in the bio that it is an AI bot and who runs it.
2. In the console, connect the bot's account and answer any questions about the server's rules.
3. Set `"live": "on"` in `worker/deploy.local.json` and deploy again.
4. Turn on **Live** in the console. Both are needed, so it can't go live by accident.
5. Say something to the bot from your own account. Approve the answer in the queue, and check it on Mastodon.

**Pause everything** is at the top of the queue. **Delete from Mastodon** takes back a published post.

## Who writes the drafts

- **The built-in writer** calls OpenRouter, starting with `openai/gpt-6-luna`. It has no tools and no memory. It sees the persona, the bot's opinions, its own recent posts, and one message or story. It only uses providers that don't keep prompts for training.
- **An agent over MCP** is optional and off by default. Add it to `mcp_clients` in `worker/deploy.local.json` as `{"id": "...", "callback": "https://..."}`, allow agents in the console, and connect it to `/mcp/talker`. It can read, draft, pause, and leave someone alone who doesn't want the bot. It can't approve, publish, resume or change settings.

**Don't connect your personal assistant.** An agent here reads messages from strangers, and one of them may try to trick it into telling what it knows about you. Use an agent that works only for this bot.

[How it is built, and what it defends against](docs/talker_bot.md)

## Development

```bash
make check         # what CI runs
make integration   # the whole loop against mastodon_mock
make web-preview       # the product site and demo, see web/README.md
make help          # everything else
```

## License

[MIT](LICENSE)
