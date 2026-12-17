import { defineHandler, defineHead, type InferProps } from "void";
import { getUser } from "void/auth";
import { safeNext } from "../src/access";

export type Props = InferProps<typeof loader>;

export const loader = defineHandler((c) => {
  const next = safeNext(c.req.query("next"));
  if (getUser()) return c.redirect(new URL(next, c.req.url));
  // Better Auth reports a refused sign-in, such as a non-member's, as `?error=...`.
  return { next, error: c.req.query("error") ?? null };
});

export const head = defineHead(() => ({ title: "Sign in · Seabed" }));
