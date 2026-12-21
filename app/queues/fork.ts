import { defineQueue } from "void";
import { logger } from "void/log";
import { processForkRun, type ForkMessage } from "../src/fork-runs";

export const maxRetries = 5;
export const retryDelay = 60;

export default defineQueue<ForkMessage>(async (batch) => {
  for (const message of batch.messages) {
    try {
      await processForkRun(message.body);
      message.ack();
    } catch (error) {
      logger.error("seabed.fork.failed", { ...message.body, error: String(error) });
      message.retry();
    }
  }
});
