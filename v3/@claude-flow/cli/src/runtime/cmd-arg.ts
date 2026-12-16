/**
 * Quote one argument for a command line that cmd.exe parses: the line Node
 * builds for `spawn(..., { shell: true })` on Windows, where it joins the
 * command and its arguments with spaces. Two parsers read the result:
 * cmd.exe, which acts on ( ) % ! ^ " < > & | ; , outside quotes, and then the
 * program's own argv splitter, which follows the CreateProcess rules for
 * quotes and backslashes. The argument is quoted for the second parser, then
 * every metacharacter, the quotes included, is caret-escaped for the first, so
 * cmd.exe never enters a quoted run and hands the quoted form through intact.
 *
 * Not for the command itself, which cmd.exe tokenizes differently (a caret
 * before its quote splits a path at its first space): use cmdShellInvocation.
 * It is a twin of escapeCmdArg in the ruflo-hook.cjs template
 * (init/helpers-generator.ts); keep the two in step.
 */
export function escapeCmdArg(arg: string): string {
  let s = String(arg);
  // Double the backslashes that end up before a quote, then escape the quote.
  s = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  s = `"${s}"`;
  return s.replace(/[()%!^"<>&|;,]/g, '^$&');
}

/**
 * The command and argv to pass to `spawn(..., { shell: true })` on Windows
 * when the target may be a .cmd or .bat file, which only cmd.exe can start.
 * Prefer starting the real program without a shell (resolveNpxLaunch in
 * browser-command.ts does that for npx); this is for targets that cannot be
 * resolved.
 *
 * The command is wrapped in plain quotes, which cmd.exe takes as one token.
 * Each argument goes through escapeCmdArg. A batch file passes its arguments
 * on through %*, which cmd.exe parses a second time, and there no escaping
 * keeps a `"` from ending a quoted run and exposing what follows it, so an
 * element that contains `"` is refused (a Windows path never does). A `%` in
 * the command is refused too: inside quotes cmd.exe still expands %NAME%.
 */
export function cmdShellInvocation(command: string, args: readonly string[]): { command: string; args: string[] } {
  if (/["%]/.test(command)) throw new Error(`cmd.exe command must not contain " or %: ${command}`);
  const quoted = args.find((a) => a.includes('"'));
  if (quoted !== undefined) throw new Error(`cmd.exe argument must not contain ": ${quoted}`);
  return { command: `"${command}"`, args: args.map(escapeCmdArg) };
}
