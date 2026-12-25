import { app, defaultDeps } from './app';
import { tick } from './bot/tick';

/** The entry module exports only handlers: workerd treats named exports as entrypoints. */
export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env) {
    await env.JOBS.send('tick');
  },
  async queue(batch: MessageBatch, env: Env) {
    for (const message of batch.messages) {
      await tick(env, defaultDeps);
      message.ack();
    }
  },
} satisfies ExportedHandler<Env>;
