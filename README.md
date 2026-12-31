<h1 align="center">BayaCast</h1>

<p align="center"><b>Social media for one person, in your own Cloudflare account.</b><br>Free and open source. Part of the <a href="https://bayaflock.com">BayaFlock</a> family.</p>

> **Early work.** Today you can install BayaCast, make it yours and sign in safely. It cannot write, plan or send posts yet.

BayaCast will be a tool to collect ideas, plan posts, schedule them and answer comments, on its own or with your AI agent.

- **Yours.** It runs in your own Cloudflare account, with your own AI agent and your own keys.
- **No markup.** You pay the networks, your AI and Cloudflare directly. We add nothing to their prices.
- **You approve.** An agent writes the drafts. By default, nothing goes out before you say yes.

## Install

You need a Cloudflare account, a GitHub or GitLab account and an authenticator app. The free Cloudflare plan is enough to start.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Bayaflock/bayacast)

1. Press the button and choose the Cloudflare account that should hold BayaCast.
2. Cloudflare asks for two secrets. Let your password manager make both, and keep them there.
   - `MASTER_KEY`: 40 or more characters. It locks the secrets in your database.
   - `SETUP_CODE`: 12 or more characters. It proves that this BayaCast is yours.
3. Wait until Cloudflare is done, then open the new address. It ends with `workers.dev`.
4. Type your setup code, make a passkey, connect your authenticator app and save the recovery codes.

**Using your own domain?** Add it in Cloudflare before step 4. A passkey belongs to one address and does not move to another.

## Updates

There is no update button yet. It comes with the first version that can post. Until then, BayaCast is for trying out.

## Order of the work

1. **Base:** install, database, safe sign-in. *This is where we are.*
2. **First posts:** editor, pictures, calendar, Bluesky and Mastodon.
3. **More networks:** X, LinkedIn, Facebook, Instagram, Threads and YouTube.
4. **Agents:** connect Claude, ChatGPT or another agent. It drafts, you approve.
5. **Search and inbox**, then tools to grow.

A plan, not a promise. There is no date yet, and the order can change.

## How your account is protected

- Two steps to sign in: a passkey, then a code from your authenticator app. There is no password.
- Ten recovery codes, each good for one use. Only their fingerprints are stored.
- The key of your authenticator app is encrypted with `MASTER_KEY`, which never enters the database.
- Risky steps ask for a fresh code. After 10 wrong codes there is a pause of 15 minutes.

This lowers the risk. It cannot remove it: whoever controls your Cloudflare account controls your BayaCast, so protect that account with two steps too. Somebody who sends a flood of requests can use up the daily limit of Cloudflare's free plan; BayaCast then rests until the next day.

## For developers

One Worker, one D1 database, no build step for the pages. Node.js 22.

```sh
npm install
cp .dev.vars.example .dev.vars   # fill in both values
npm run dev
npm run check && npm test        # the test needs Chrome, or CHROMIUM=/path/to/chrome
```

## Licence

[AGPL-3.0](LICENSE). If you run a changed copy for others, you must offer them its source code. The names and the bird are not part of the licence, see [NAME.md](NAME.md). Optional paid add-ons on bayaflock.com are planned; they are separate and not open source.

BayaCast comes without any warranty. You are responsible for your posts, your accounts and the bills of the services you connect. It is independent and not endorsed by the companies named here.

Installed for me.

