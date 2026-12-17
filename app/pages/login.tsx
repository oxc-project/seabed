import { useState } from "react";
import { auth } from "void/client";
import type { Props } from "./login.server";

export default function LoginPage({ next, error }: Props) {
  const [pending, setPending] = useState(false);

  async function signIn() {
    setPending(true);
    await auth.signIn.social({
      provider: "github",
      callbackURL: next,
      errorCallbackURL: `/login?next=${encodeURIComponent(next)}`,
    });
  }

  return (
    <>
      <h1>Sign in</h1>
      <p className="lede">Seabed is open to members of the oxc-project organization on GitHub.</p>
      {error && (
        <p className="login-error" role="alert">
          {error === "unable_to_get_user_info"
            ? "That GitHub account isn't a member of oxc-project."
            : `Sign-in failed (${error}).`}
        </p>
      )}
      <button type="button" className="login-button" onClick={signIn} disabled={pending}>
        {pending ? "Redirecting to GitHub…" : "Sign in with GitHub"}
      </button>
    </>
  );
}
