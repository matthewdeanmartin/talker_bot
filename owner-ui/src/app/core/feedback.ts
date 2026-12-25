import { OAuthError } from './mastodon-oauth.service';
import { ApiError } from './owner-api.service';

const messages: Record<string, string> = {
  network_error: 'Could not reach the Worker. Check that it is running, then try again.',
  no_session: 'Sign in again to continue.',
  not_owner: 'That account is not set up as the owner of this bot.',
  that_is_your_account: 'That is your own account. Sign in to Mastodon as the bot instead.',
  server_bans_ai_bots:
    'That server bans AI bots, so nothing was saved. Pick another server, or change the server policy setting first.',
  wrong_scopes: 'Mastodon granted different access than the bot needs. Nothing was saved.',
  scopes_unverifiable: 'That server cannot confirm what access was granted. Nothing was saved.',
  disconnect_first: 'Disconnect the current bot account before connecting another one.',
  type_the_server_name: 'Type the server name exactly to confirm.',
  say_who_gave_permission: 'Write down who gave permission, and when.',
  changed_meanwhile: 'This draft changed since you opened it. Read the new version.',
  opted_out: 'This person asked the bot to stop.',
  thread_cap: 'The bot has already answered this person three times in this thread.',
  too_long: 'Too long for one post, once the label and link are added.',
  no_links: 'Leave links out. The source link is added for you.',
  no_mentions: 'Leave @mentions out. The person being answered is added for you.',
  no_hashtags: 'Leave hashtags out.',
  no_bot_account: 'Connect the bot account first.',
  agent_access_off: 'Agent access is off. Turn it on first.',
  upstream_unauthorized: 'Mastodon did not accept the sign-in.',
};

export function feedback(err: unknown): string {
  if (err instanceof ApiError)
    return messages[err.code] ?? `That didn't work (${err.code}). Check the current state first.`;
  if (err instanceof OAuthError) return err.message;
  return "That didn't work. Check the server name and your connection.";
}
