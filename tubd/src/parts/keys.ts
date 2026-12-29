// Who may publish updates, and where they are downloaded from. Only these constants decide it: no setting, variable or
// argument does, because whoever could change one could install anything on this machine.
// An empty key opens nothing: that channel has no updates yet.
export const KEYS = { stable: '', nightly: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAdBoABHyvGVKAdDhg3OHRq9XH7dXBRY4q9KYdpMBgsb4=\n-----END PUBLIC KEY-----\n' };
export const RELEASES = 'https://github.com/New-Kringster/shebang-tubs/releases/';
