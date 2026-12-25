// How each app logo in /template-icons sits on its tile. Made by
// scripts/logo-backing.py: run it again after adding or changing a logo.

/** Logos that are a tile of their own: they fill the mark. */
export const FULL = new Set([
  '9router', 'anythingllm', 'argilla', 'babybuddy', 'bento-pdf', 'bookstack', 'changedetection', 'checkmate', 'cyberchef',
  'directus-with-postgresql', 'directus', 'docmost', 'documenso', 'dolibarr', 'drizzle-gateway', 'easyappointments', 'engram', 'excalidraw',
  'faraday', 'firefly', 'fizzy', 'flowise-with-databases', 'flowise', 'getoutline', 'glance', 'glitchtip', 'goatcounter', 'hatchet',
  'hermes-agent-with-webui', 'hermes-agent', 'homepage', 'hoppscotch', 'infisical', 'inngest', 'joplin', 'labelstudio', 'linkwarden',
  'memos', 'metamcp', 'nocobase', 'nocodb', 'once-campfire', 'onetimesecret', 'pairdrop', 'plex', 'plunk', 'pocket-id-with-postgresql',
  'pocket-id', 'prefect', 'proxyscotch', 'rallly', 'reactive-resume', 'redis-insight', 'ryot', 'satisfactory', 'seaweedfs', 'sequin',
  'sessy', 'signoz', 'silverbullet', 'simstudio', 'soju', 'soketi', 'strapi', 'sure', 'termix', 'traccar', 'twenty', 'typesense',
  'unstructured', 'usesend', 'wordpress-with-mariadb', 'wordpress-with-mysql', 'wordpress-with-openlitespeed', 'wordpress-without-database',
]);
/** Light logos, which would vanish on white: they get a dark tile. */
export const LIGHT = new Set([
  'alexandrie', 'appsmith', 'celld', 'classicpress-with-mariadb', 'classicpress-with-mysql', 'classicpress-without-database', 'cloudbeaver',
  'cloudreve', 'code-server', 'convex', 'cryptgeon', 'deno-kv', 'dograh', 'ghost', 'jitsi', 'leantime', 'livekit', 'mailpit', 'monica',
  'neon-ws-proxy', 'ollama-with-open-webui', 'open-webui', 'paperless', 'passbolt', 'pocketbase', 'postiz', 'rybbit', 'sonarr', 'umami',
  'uptime-kuma-with-mariadb', 'uptime-kuma-with-mysql', 'uptime-kuma',
]);
