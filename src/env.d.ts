// Typed at Cloudflare during the install, so they are not in wrangler.jsonc.
// NETWORKS is set only by the tests: the address of stand-ins for Bluesky and Mastodon.
interface Env { MASTER_KEY: string; SETUP_CODE: string; NETWORKS?: string }
