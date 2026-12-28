// Runs one of the commands that make an update, and prints only the message of what goes wrong. A key that was given in
// place of a file is refused before anything reads the arguments, because most messages name what they were given.
const KEY = /[\r\n]|PRIVATE KEY|MC4CAQAwBQYDK2VwBCIEI/;

export async function command(run) {
  try {
    const args = process.argv.slice(2);
    if (args.some((arg) => KEY.test(arg))) throw Error('an argument holds a key, or more than one line: give the name of the file it is in. If it was a private key, make a new one, because your shell keeps what you typed');
    await run(args);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
