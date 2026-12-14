import { defineQueue } from "void";
import { logger } from "void/log";
import { reportRun } from "../src/publish";

export const maxRetries = 5;
export const retryDelay = 30;

export default defineQueue<{ runId: number }>(async (batch) => {
  // Shards of one run often land in the same batch; report each run once.
  const byRun = new Map<number, (typeof batch.messages)[number][]>();
  for (const message of batch.messages) {
    const messages = byRun.get(message.body.runId) ?? [];
    messages.push(message);
    byRun.set(message.body.runId, messages);
  }

  // Sequential, so two architectures of one pull request don't race to create its comment.
  for (const [runId, messages] of byRun) {
    try {
      const outcome = await reportRun(runId);
      for (const message of messages) {
        if (outcome === "retry") message.retry({ delaySeconds: 10 });
        else message.ack();
      }
    } catch (error) {
      logger.error("seabed.report.failed", { runId, error: String(error) });
      for (const message of messages) message.retry();
    }
  }
});
