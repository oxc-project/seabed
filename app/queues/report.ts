import { defineQueue } from "void";
import { logger } from "void/log";
import { reportRun, settleRun, type ReportMessage } from "../src/publish";

export const maxRetries = 5;
export const retryDelay = 30;

export default defineQueue<ReportMessage>(async (batch) => {
  // Shards of one run often land in the same batch; handle each run once.
  const groups = new Map<string, (typeof batch.messages)[number][]>();
  for (const message of batch.messages) {
    const key = `${message.body.settle ? "settle" : "report"}:${message.body.runId}`;
    const messages = groups.get(key) ?? [];
    messages.push(message);
    groups.set(key, messages);
  }

  // Sequential, so two architectures of one pull request don't race to create its comment.
  for (const messages of groups.values()) {
    const { runId, settle } = messages[0].body;
    try {
      let outcome = "done";
      if (settle) await settleRun(runId);
      else outcome = await reportRun(runId);
      for (const message of messages) {
        if (outcome === "retry") message.retry({ delaySeconds: 10 });
        else message.ack();
      }
    } catch (error) {
      logger.error("seabed.report.failed", { runId, settle: settle === true, error: String(error) });
      for (const message of messages) message.retry();
    }
  }
});
