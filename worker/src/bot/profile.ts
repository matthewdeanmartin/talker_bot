import { array, object, visible } from '../mcp/format';
import { NO_BOTS } from './consent';

/** Everything a profile says: name, bio and fields. */
export const profileWords = (account: Record<string, unknown>) =>
  [
    account['display_name'],
    account['note'],
    ...array(account['fields']).flatMap((f) => [object(f)['name'], object(f)['value']]),
  ]
    .map((v) => visible(v, 2000, 20_000))
    .join('\n');
export const objects = (account: Record<string, unknown>) => NO_BOTS.test(profileWords(account));
