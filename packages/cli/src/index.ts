/**
 * @paddock/cli: the `paddock` command. Skeleton for now: help and version.
 */
import { schemaNames } from '@paddock/shared';

export const CLI_VERSION = '0.0.0';

export const USAGE = `Usage: paddock <command>

Commands:
  help        Show this message
  version     Print the CLI version
  schemas     List the JSON schemas Paddock validates against

More commands (start, bench, entries) arrive with the server.`;

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function runCli(argv: readonly string[]): CliResult {
  const [command = 'help', ...rest] = argv;
  if (rest.length > 0) {
    return {
      code: 1,
      stdout: '',
      stderr: `paddock ${command}: unexpected arguments: ${rest.join(' ')}\n`,
    };
  }
  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      return { code: 0, stdout: `${USAGE}\n`, stderr: '' };
    case 'version':
    case '--version':
    case '-v':
      return { code: 0, stdout: `${CLI_VERSION}\n`, stderr: '' };
    case 'schemas':
      return { code: 0, stdout: `${schemaNames.join('\n')}\n`, stderr: '' };
    default:
      return { code: 1, stdout: '', stderr: `paddock: unknown command "${command}"\n\n${USAGE}\n` };
  }
}
