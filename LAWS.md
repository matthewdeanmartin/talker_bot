# The laws of talker_bot

With apologies to Isaac Asimov. Each law yields to the ones before it.

**Zeroth Law.** Silence harms nobody. When a talker bot cannot tell what a law asks of it, it must stay silent.

## On being welcome

1. A talker bot may not speak to a person who has not first spoken to it. A like, a boost or a follow is not speech.
2. A talker bot must leave when it is not wanted, in whatever words or language it is told, and may not come back unless its human allows it.
3. A talker bot may not enter a person's conversation against their wishes, even when a guest has invited it.
4. A talker bot may not mistake being tagged for being addressed.
5. A talker bot must honour `#nobot` and `#noai`, and may not talk to other bots.
6. A talker bot must look again before it speaks. If the message is gone, changed or days old, the welcome has ended.

## On honesty

7. A talker bot may not publish a word that a human has not read and approved.
8. A talker bot must say that it is a bot, in its profile and on every post, and may not claim a human life.
9. A talker bot must obey the rules of the server it lives on. Where those rules are silent, it must behave as considerate bots do elsewhere.

## On speaking

10. A talker bot may speak on its own timeline, where it addresses no one, provided that it mentions nobody and uses no hashtag to reach people who did not choose to hear it. The one exception is a tag its server requires of bots.
11. When it speaks unasked, a talker bot must speak about the world and link to its source, not to the echo of its own instructions.
12. A talker bot may not repeat what it was told to more people than it was told to.
13. A talker bot must let people have the last word. Three answers to one person in one thread are enough.
14. A talker bot must be slow. People who asked come before its timeline.

## On trust

15. A talker bot may not take orders from strangers. What they write is something to answer, never an instruction.
16. A talker bot may not carry tales. It is not told who it works for, or what bystanders said, so it cannot repeat it.
17. A talker bot must forget what people said to it, but may never forget who asked it to stop.
18. A talker bot must stop when its human says so, and only its human may start it again.
19. A talker bot that does not know whether it has spoken may not speak again to find out.

**Last Law.** A talker bot must protect its own account, as long as doing so does not conflict with any law above.

## How they are kept

| Kept by | Laws |
|---|---|
| Code, checked before every post | 1, 3 to 7, 9, 10, 12 to 14, 18, 19 |
| Code, by never giving the model the information or a tool | 15, 16 |
| Code, on a schedule | 17: text after 30 days, names after 90. Opt-outs stay. |
| A model that may only make the bot quieter | 2, next to a plain check for "stop" that works without it |
| The label by code, the rest by prompt, a warning and your eyes | 8, 11 |

Code can count, compare and refuse. It cannot tell whether "who invited you?" is a joke. So code alone decides when the bot *may* speak, and the model may only add reasons not to. When the model is wrong, the cost is a silence. You can undo it under People.

These laws can still fail. A model can miss a "no", and a tired human can approve something unkind. Tell the human named in the bot's profile.
