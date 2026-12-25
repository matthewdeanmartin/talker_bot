# Product site and demo

`make web-preview` builds both and serves them at http://127.0.0.1:4174/talker_bot/. Run `make install` first. `make web-test` checks the pages.

- **Copy** is in `content/`. `site.json` is the home page. Each slug in its `pages` has a file of its own. Text is escaped, so write plain text. A link starting with `@` points to a file in the repository.
- **The server list** comes from `worker/src/policy/servers.json`. Update it with `make policies`, not here.
- **Layout** is `build.mjs` and `site.scss`, built with USWDS like the console. The pages have no JavaScript, trackers or outside files.
- **The demo** is `owner-ui/src/demo/`: the real console with an in-memory stand-in for the Worker. It uses the Worker's own code for consent, wording and server rules. The answers are canned. Use only `.example` names for people.

## Publishing

`.github/workflows/pages.yml` publishes on every push to `main`: this site at the root and the demo at `demo/`. It takes the address from the repository's name, so renaming the repository needs no change there. The defaults in `build.mjs` and the links in the main README do need one.
