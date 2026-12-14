import { Link } from "@void/react";

export default function NotFound() {
  return (
    <>
      <h1>Not found</h1>
      <p className="lede">Seabed has no results here.</p>
      <Link href="/">Back to all repositories</Link>
    </>
  );
}
