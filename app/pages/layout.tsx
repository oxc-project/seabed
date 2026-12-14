import { Link } from "@void/react";
import type { ReactNode } from "react";
import "./style.css";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="site-header">
        <nav>
          <Link href="/" className="wordmark">
            Seabed
          </Link>
          <a href="https://github.com/oxc-project/seabed">GitHub</a>
        </nav>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
