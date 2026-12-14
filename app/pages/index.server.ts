import { defineHandler, defineHead, type InferProps } from "void";
import { listRepositories } from "../src/runs";

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async () => {
  const repositories = await listRepositories();
  return {
    repositories: repositories.map((row) => ({ ...row, lastUpload: row.lastUpload ?? 0 })),
  };
});

export const head = defineHead(() => ({ title: "Seabed" }));
