import type { Fetch } from '../mastodon/client';
import { mastodonRead, UpstreamError } from '../mastodon/client';
import { object, visible } from '../mcp/format';
import { STALE_SECONDS } from './consent';
import { objects } from './profile';
import { replyVisibility } from './compose';
import type { Draft, Mention } from './drafts';
import type { CurrentPolicy } from './state';

/**
 * A human may take days to approve an answer. Right before it goes out, look at
 * the message again: is the person still there, still saying that, and still
 * happy to hear from a bot? Null means yes.
 */
export type Unwelcome = 'gone' | 'changed' | 'nobot' | 'stale';

/** What someone wrote, the way it is stored and compared. */
export const wordsOf = (status: Record<string, unknown>) =>
  visible(status['content'], 2000, 20_000);

export async function stillWelcome(
  fetchFn: Fetch,
  base: string,
  token: string,
  now: number,
  policy: CurrentPolicy,
  draft: Draft,
  mention: Mention,
): Promise<{ reason: Unwelcome; text: string } | null> {
  if (mention.said_at < now - STALE_SECONDS) return { reason: 'stale', text: '' };
  let status: Record<string, unknown>;
  try {
    status = object(
      await mastodonRead(
        fetchFn,
        base,
        token,
        `/api/v1/statuses/${mention.id}`,
        new URLSearchParams(),
      ),
    );
  } catch (err) {
    // Deleted, or its author has blocked the bot. Mastodon says 404 to both.
    if (err instanceof UpstreamError && err.code === 'not_found')
      return { reason: 'gone', text: '' };
    throw err;
  }
  if (status['id'] !== mention.id) throw new UpstreamError('bad_response');
  if (objects(object(status['account']))) return { reason: 'nobot', text: '' };
  const text = wordsOf(status);
  const visibility = typeof status['visibility'] === 'string' ? status['visibility'] : 'direct';
  if (text !== mention.text || replyVisibility(visibility, policy.visibility) !== draft.visibility)
    return { reason: 'changed', text };
  return null;
}
