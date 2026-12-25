# talker_bot: every command lives here. `make help` lists them.
# Add ENV=staging to act on staging. Leaving it out means production.
export WRANGLER_SEND_METRICS := false
ENV_NAME := $(if $(ENV),$(ENV),production)
SUFFIX := $(if $(ENV),-$(ENV))
DB := talker_bot$(if $(ENV),_$(ENV))
FLAGS = --config wrangler.$(ENV_NAME).local.toml $(if $(ENV),--env $(ENV),--env="")
WORKER_ORIGIN ?= http://127.0.0.1:8790
export WORKER_ORIGIN

SHELL := /bin/bash
.DEFAULT_GOAL := help

.PHONY: help install check fmt integration dev-vars api cert build site setup secrets deploy policies policies-accept readme web web-test web-preview
help:
	@echo "  make install           Install Worker and console packages"
	@echo "  make check             Everything CI runs: format, types, lint, tests, builds"
	@echo "  make integration       The whole loop against mastodon_mock, on this computer"
	@echo "  make dev-vars          Write worker/.dev.vars (OWNER=you@your.server)"
	@echo "  make api               Run the Worker locally on 127.0.0.1:8790"
	@echo "  make cert              Issue the local HTTPS certificate (needs mkcert)"
	@echo "  make build             Build the console for WORKER_ORIGIN"
	@echo "  make site              Serve the console at https://talkerbot.localhost:8844"
	@echo "  make setup             Create the Cloudflare database and queue"
	@echo "  make secrets           Set the Worker's secrets (prompts, never echoed)"
	@echo "  make deploy            Check, migrate and deploy"
	@echo "  make web               Build the product site and demo into web/dist"
	@echo "  make web-preview       Build and serve them on 127.0.0.1:4174"
	@echo "  make web-test          Check the product site"
	@echo "  make policies          Compare reviewed server rules with the live servers"
	@echo "  make policies-accept   Record them as reviewed, and update the README"

install:
	npm ci
	cd worker && npm ci
	cd owner-ui && npm ci
check:
	npx prettier --check .
	node --test scripts/*.test.mjs web/*.test.mjs
	cd worker && npm run check
	cd owner-ui && npm run check
	uv run pytest -q
fmt:
	npx prettier --write .
integration:
	node --test scripts/integration/loop.mjs

dev-vars:
	@test -n "$(OWNER)" || { echo 'usage: make dev-vars OWNER=you@your.server'; exit 2; }
	@test ! -f worker/.dev.vars || { echo 'worker/.dev.vars exists. Edit it instead.'; exit 2; }
	@{ echo "OWNER_ACTORS=$(OWNER)"; \
	  echo "TOKEN_MASTER_KEY=$$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")"; \
	  echo "OPENROUTER_API_KEY="; echo "ALLOW_HTTP_LOOPBACK=true"; echo "LIVE=mock"; } > worker/.dev.vars
	@echo "Wrote worker/.dev.vars. Add a separate, capped OpenRouter key."
api:
	cd worker && npx wrangler d1 migrations apply talker_bot --local
	cd worker && npx wrangler dev --ip 127.0.0.1 --port 8790
cert:
	mkdir -p .run
	mkcert -cert-file .run/site.pem -key-file .run/site.key talkerbot.localhost
build:
	cd owner-ui && npm run theme && npx ng build --output-path ../.run/owner-ui --define "TALKER_BOT_API=$$(node -p 'JSON.stringify(new URL(process.env.WORKER_ORIGIN).origin)')"
	node -e "require('node:fs').writeFileSync('.run/owner-ui/api-origin',new URL(process.env.WORKER_ORIGIN).origin)"
site:
	node scripts/site.mjs

setup:
	cd worker && npx wrangler d1 create $(DB) --no-update-config
	cd worker && npx wrangler queues create talker-bot-jobs$(SUFFIX)
	@echo 'Put the database ID in worker/deploy.local.json: {"$(ENV_NAME)":{"database_id":"...","live":"off","mcp_clients":[]}}'
secrets:
	@for s in OWNER_ACTORS TOKEN_MASTER_KEY OPENROUTER_API_KEY; do (cd worker && npx wrangler secret put $$s $(if $(ENV),--env $(ENV),--env="")) || exit 1; done
deploy: check
	node scripts/profile.mjs $(ENV_NAME)
	cd worker && npx wrangler d1 migrations apply $(DB) --remote $(FLAGS)
	cd worker && npx wrangler deploy $(FLAGS)

policies:
	uv run python -m policy_fetcher.servers
policies-accept:
	uv run python -m policy_fetcher.servers --accept
readme:
	uv run python -m policy_fetcher.servers --readme

# The public site. PUBLIC_URL and REPO_URL override the defaults in web/build.mjs.
web:
	node web/build.mjs
	cd owner-ui && npm run theme && npx ng build --configuration demo
	cp -r owner-ui/dist/demo/browser web/dist/demo
web-test:
	node --test web/*.test.mjs
web-preview: web
	node web/preview.mjs
