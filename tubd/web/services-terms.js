// @ts-check
// Shared verbatim with Desktop, and read by tubd (src/consent.ts) for the version.

/**
 * Every change to the terms that matters, newest first: the day it was made
 * and what it means for the owner. The newest is the terms' version. Owners
 * who agreed to an older one are asked to agree again, and shown the changes
 * since. Fixing a typo needs no entry.
 * @type {{ version: string, changes: string[] }[]}
 */
export const termsUpdates = [
  { version: '2026-12-25', changes: [
    'Telemetry is always optional now. Before, it was required while Shebang services were on.',
    'A new section 8 lists the records Shebang keeps when you use its services: account sign-ins and failed attempts, the amount of traffic relayed, and Shebang MESH connections, kept for about 7 days.',
    'Section 5 now says that the tubs.dev relay does not keep the contents of your traffic. How much passes through is recorded.',
  ] },
];
export const termsVersion = termsUpdates[0]?.version ?? '';

/** @type {[string, string | string[], string?][]} */
export const serviceTerms = [
  ['1. The services', 'Shebang services are optional extras hosted by Shebang for tubs instances, such as shebang account identity, with more to come. They may change, gain limits or be withdrawn at any time. You will be notified of any changes by email.'],
  ['2. tubs works without Shebang', 'tubs is self-hosted and can function on its own. You can use it without Shebang services, turn them off at any time, and keep running your tubs; only the features these services provide stop.'],
  ['3. Your account', 'Some services need a shebang account. You keep it secure, and you are responsible for what your tubs do with the services.'],
  [
    '4. Acceptable use',
    ['harming people;', 'military use;', 'causing social unrest or inciting violence;', 'terrorism, or supporting it;', 'pornography or other sexually explicit content;', 'copyright infringement;', 'abuse, spam, attacks on others, or anything illegal where you or Shebang are.'],
    'Shebang services must not be used, by you or by your tubs, for:',
  ],
  ['5. Your data and privacy', 'Your tubs run on machines you control, so you are responsible for the privacy and security of the data in them. Shebang is not responsible for data in tubs you host yourself. Shebang keeps only what a service needs to work, such as the names your tubs use and the records in section 8. tubs.dev addresses reach your machine through Shebang\'s relay server, which passes that traffic on without keeping its contents.'],
  ['6. Shebang Identity Service (SbIS)', 'Shebang Identity Service (SbIS) is an identity provider and only provides identity: it tells your app who someone is when they sign in. What your app does with that information afterwards, and how it is stored and handled, is your responsibility. Using SbIS DOES NOT mean your app is automatically safe, and Shebang is not responsible for security breaches of any kind or form on your apps. You are solely responsible for what you do with your own data in your own instance.'],
  ['7. Analytics and telemetry', 'Analytics counts your tubs\' traffic and their most popular pages for you, and you can turn it off for individual tubs. Telemetry is separate. About once a minute it sends Shebang totals that do not identify you: how long tubs has been running, how many tubs take part, and their visitors, page views and requests. It never includes tub names, addresses or accounts, and it leaves out tubs with analytics turned off. Telemetry starts on for new instances and is always optional: you can turn it off at any time, whether or not you use Shebang services.'],
  [
    '8. Records of the services you use',
    [
      'Shebang account, including signing in to your dashboard with it: sign-ins and failed attempts, with details such as the time, network address and browser, to protect your account;',
      'traffic relayed through Shebang, such as tubs.dev addresses, port relays and TURN: the number of connections and how much data passes through, to apply limits and keep the services running;',
      'Shebang MESH: connections between your machines that go through Shebang\'s network, or that it blocks, with the machines, times and amount of data, kept for about 7 days.',
    ],
    'Shebang services run on Shebang\'s servers, so using them leaves records there even when telemetry is off. Shebang keeps none of these for an instance that uses neither the services nor a shebang account. They include:',
  ],
  ['9. Suspension', 'Shebang reserves the right to ban, or temporarily suspend, Shebang services for your account if a breach of these terms is suspected. Your instance can and will continue running, just without access to Shebang services.'],
  ['10. No warranty', 'The services are provided as they are, without a guarantee that they are always available. Shebang is not liable for losses from an outage.'],
  ['11. Changes', 'These terms may be updated. You will be asked to agree again before a change that matters takes effect.'],
];
