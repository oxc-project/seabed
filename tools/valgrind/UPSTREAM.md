# Upstream Valgrind

`src/` holds Valgrind's source, imported unmodified from the official repository and then
changed by Seabed's own commits.

- Repository: <https://sourceware.org/git/valgrind.git>
- Tag: `VALGRIND_3_26_0`
- Commit: `218cee2feb2556b6b4b8991cf0977256b801e3e5`

Valgrind is licensed under the GNU General Public License, version 2 or later. See
[`src/COPYING`](src/COPYING). Seabed's changes to `src/` are under the same license.

## Importing a new release

Replace `src/` with the new tag's tree in one commit, then replay Seabed's changes:

```sh
git clone --depth 1 --branch VALGRIND_X_Y_Z https://sourceware.org/git/valgrind.git /tmp/valgrind
git rm -rq tools/valgrind/src
mkdir tools/valgrind/src
git -C /tmp/valgrind archive HEAD | tar -x -C tools/valgrind/src
# Upstream tracks files that its own .gitignore lists, so add with -f.
git add -f tools/valgrind/src
git commit -m "chore(valgrind): import Valgrind X.Y.Z"
# Then cherry-pick each commit that changed tools/valgrind/src after the previous import.
git log --oneline <previous-import>..<old-head> -- tools/valgrind/src
```

Update the tag and commit above in the import commit.
