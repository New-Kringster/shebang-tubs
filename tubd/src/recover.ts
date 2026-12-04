// Forgot password, from a shell on the machine: prints a one-time recovery
// code to enter on the sign-in page, so nobody has to dig through tubd's logs.
//
//   docker compose exec tubd recover     (the image puts `recover` on PATH)
//   TUBD_DIR=/path node src/recover.ts   (tubd run by hand)
//
// Only someone who can run commands on the machine can use it, the same trust
// as reading the console. The code works for 15 minutes; Auth explains the rest.
import path from 'node:path';
import { AuthError, RECOVERY, writeRecoveryCode } from './auth.ts';

const dir = process.env.TUBD_DIR;
if (!dir || !path.isAbsolute(dir)) {
  console.error('TUBD_DIR must be set to tubd\'s folder (an absolute path), as it is for tubd itself');
  process.exit(1);
}
try {
  const { code } = await writeRecoveryCode(path.join(dir, '.tubd'));
  console.log(
    [
      '',
      `  Recovery code: ${code}`,
      `  Enter it on the sign-in page (Forgot password?) within ${Math.round(RECOVERY.ttlMs / 60_000)} minutes to set up a local account.`,
      '  Any code asked for before this one stops working.',
      '',
    ].join('\n'),
  );
} catch (err) {
  console.error(err instanceof AuthError ? err.message : err);
  process.exit(1);
}
