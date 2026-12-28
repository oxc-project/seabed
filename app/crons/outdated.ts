import { defineScheduled } from "void";
import { markOutdatedComments } from "../src/publish";

export const cron = "17 * * * *";

export default defineScheduled(async () => {
  await markOutdatedComments();
});
