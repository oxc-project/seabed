import { Link } from "@void/react";
import { routeUrl } from "void/routes";
import { formatTime, splitRepository } from "../src/components/time";
import type { Props } from "./index.server";

export default function HomePage({ repositories }: Props) {
  return (
    <>
      <h1>Seabed</h1>
      <p className="lede">
        Instruction counts for Oxc benchmarks, measured on every pull request and compared with the base branch.
      </p>
      <div className="card">
        {repositories.length === 0 ? (
          <p className="empty">
            No results yet. Upload from GitHub Actions with the{" "}
            <a href="https://github.com/oxc-project/seabed/tree/main/actions/upload">upload action</a>.
          </p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Repository</th>
                  <th className="num">Runs</th>
                  <th className="num">Last upload</th>
                </tr>
              </thead>
              <tbody>
                {repositories.map((row) => (
                  <tr key={row.repository}>
                    <td>
                      <Link href={routeUrl("/repos/[owner]/[repo]", { params: splitRepository(row.repository) })}>
                        {row.repository}
                      </Link>
                    </td>
                    <td className="num">{row.runs}</td>
                    <td className="num muted">{formatTime(row.lastUpload)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
