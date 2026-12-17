import { Link, useShared } from "@void/react";
import type { ReactNode } from "react";
import { auth } from "void/client";
import "./style.css";

export default function Layout({ children }: { children: ReactNode }) {
  const user = useShared<{ auth?: { user?: { name: string } | null } | null }>().auth?.user;

  async function signOut() {
    await auth.signOut();
    window.location.assign("/login");
  }

  return (
    <>
      <header className="site-header">
        <nav>
          <Link href="/" className="wordmark">
            Seabed
          </Link>
          <a href="https://github.com/oxc-project/seabed">GitHub</a>
          {user && (
            <>
              <span className="nav-user muted">{user.name}</span>
              <button type="button" className="link muted" onClick={signOut}>
                Sign out
              </button>
            </>
          )}
        </nav>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
