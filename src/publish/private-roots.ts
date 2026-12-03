// What stays out of the public repo (scripts/publish-public.ts builds the public tree without these): the hosted page and
// what only it uses, the private examples, the internal notes. Here, in src/, so Studio's built server can read the same
// list (cloud/server.ts serves only the docs this would publish, plus the Studio guide).
export const PRIVATE_ROOTS = ["src/dashboard/", "src/demo.ts", "docs/design/dashboard.md", "src/sim/", "py/mech/live.py", "examples/", "cloud/", "docs/studio-guide.md", "docs/img/studio-guide/", "docs/rename.md", "scripts/gallery-pack.ts", "docs/launch/", "NOTES.md", "docs/backlog.md"]
export const PUBLIC_INSIDE = ["examples/learn/"]
// Whether a repo path (relative, with /) is left out of the public tree.
export const underRoots = (f: string) => !PUBLIC_INSIDE.some((p) => f.startsWith(p)) && PRIVATE_ROOTS.some((r) => (r.endsWith("/") ? f.startsWith(r) : f === r))
