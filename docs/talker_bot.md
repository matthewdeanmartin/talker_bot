# How talker_bot works

A Cloudflare Worker listens, drafts and publishes. A console on your own computer is the only place where anything is approved. It follows the stack of [good_bot](https://github.com/matthewdeanmartin/good_bot): TypeScript, Hono, the MCP SDK, D1, Queues and Cron, with an Angular console. The two share no data, tokens or tools.

## One pass, every five minutes

Cron puts one message on a queue that runs one job at a time.

1. **Listen.** Read new mentions. Apply the consent gates in code, before any model sees the text. This also runs while paused, so "stop" is always heard. Where Mastodon can ring the Worker (see below), this step waits for a ring, for something to say, or for an hour to pass.
2. **Read feeds,** hourly, if timeline posts are on.
3. **Draft** up to three messages, if the built-in writer is on. The writer may answer, decline, or say that the bot isn't welcome. The last one opts the person out.
4. **Publish** at most one approved draft, if listening worked. If the bot couldn't check for "stop", it stays silent. Answers go before timeline posts.

## When an answer is still welcome

An answer waits while anything newer from the same person is unread, since it may be "no thanks". Right before sending, the Worker fetches the message again. The draft is dropped if the message is gone, which is also what Mastodon says when the author blocked the bot, if it is older than three days, or if the profile now says no bots. An edited message is read and drafted afresh. If the check fails, nothing is sent.

## Whose conversation it is

For a reply in a thread, the Worker looks at who started the thread and who wrote the post above. If either has opted out or wants no bots, the bot stays out. If the post above already tagged the bot, a reply below it tags the bot automatically. That only counts when the person wrote the bot's name themselves, answered the bot, or is adding to their own message to the bot.

## The doorbell

Mastodon can call the Worker when someone speaks to the bot (Web Push), so "stop" is heard within seconds and the server isn't asked every five minutes. Mastodon's push message contains the bot's access token. Nobody can read it, because the Worker throws away the key it is encrypted for. A ring only has to prove which server it came from. Then the bot listens in the usual way. It needs an HTTPS address, so a Worker on your computer listens every five minutes instead.

## Where things are

- `worker/src/bot/consent.ts`: who may be answered
- `worker/src/bot/welcome.ts`: the check right before an answer goes out
- `worker/src/bot/bell.ts`: push
- `worker/src/bot/compose.ts`: what a draft may contain, labels, and advice for the reviewer
- `worker/src/bot/drafts.ts`: the queue and approvals
- `worker/src/bot/publish.ts`: pacing, sending, and recovering
- `worker/src/bot/think.ts`: the prompt and everything the model sees
- `worker/src/policy/`: reviewed server rules and how the settings apply them
- `worker/src/mcp/tools.ts`: everything an agent can do
- `worker/src/owner/routes.ts`: the console's API

## Approval

An approval stores a hash of the exact text, visibility, reply target and rules in force. Before publishing, the Worker builds the post again under the current rules. If anything differs, the draft goes back to the queue.

## Publishing once

One SQL statement claims a draft and checks pacing, pause and the live switch together. Each post carries an idempotency key. If the answer from Mastodon is lost, the draft is marked uncertain and never sent again by itself. The console looks for it on the bot's timeline before it lets you retry.

## What it defends against

| Risk | What stops it |
|---|---|
| A message tells the model what to do | The model has no tools. Strangers' text is marked as data. Links, mentions and hashtags in a draft are refused. A human reads it. |
| Someone fishes for facts about the owner | The writer and the agent never get the owner's handle, sign-in data, settings or log. Tests check this. |
| Someone rings the doorbell to keep the Worker busy | The address is random and stored as a hash. A ring must be signed by the bot's server, and several rings lead to one visit. |
| A stolen database | Mastodon tokens are encrypted with a key held as a Worker secret. Sessions and agent tokens are stored as hashes. |
| A stolen bot token | It can read and write posts as the bot, and manage its own push registration. It can't follow, boost or change the profile. Revoke it under Authorized apps on Mastodon. |
| The bot's account used to sign in to the console | Refused, and only servers that host an owner are contacted. |
| A server changes its rules | Checked weekly. New wording that seems to forbid bots stops publishing until you decide, unless you chose to ignore server rules. |

## Known limits

- The bot's bio names you, on purpose. The Worker knows your owner handle, because you sign in with it.
- A model can miss a "no", or hear one that wasn't meant. You can opt someone out or back in under People.
- A model can still draft something wrong or unkind. Your approval is the safeguard, so read before you approve.
- The rules check recognizes words in a handful of European languages. Rules in other languages, and rules that are only on a server's About page, need a human to read them.
- Private messages are ignored by default. If you turn them on, their text goes to the model provider.
- The Mastodon server needs version 4.3 or newer, so that the Worker can confirm what access it was given.
- If you connect an agent, talker_bot can't control what else that agent knows or does.
