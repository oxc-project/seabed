import { Link } from "@void/react";
import type { ComponentProps } from "react";

/** Links that switch a page between options, such as its architectures. */
export function Tabs<T extends string>({
  label,
  options,
  current,
  href,
  text = (option) => option,
}: {
  label: string;
  options: readonly T[];
  current: T;
  href: (option: T) => ComponentProps<typeof Link>["href"];
  text?: (option: T) => string;
}) {
  return (
    <nav className="tabs" aria-label={label}>
      {options.map((option) => (
        <Link key={option} className="tab" aria-current={option === current ? "page" : undefined} href={href(option)}>
          {text(option)}
        </Link>
      ))}
    </nav>
  );
}
