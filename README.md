# netlify-plugin-nx-skip-build

A Netlify Build plugin for nx monorepos: it cancels a site's build when your
change doesn't affect that site's nx app.

<p align="center">
  <a aria-label="npm version" href="https://www.npmjs.com/package/netlify-plugin-nx-skip-build">
    <img alt="" src="https://img.shields.io/npm/v/netlify-plugin-nx-skip-build">
  </a>
  <a aria-label="MIT License" href="https://www.npmjs.com/package/netlify-plugin-nx-skip-build">
    <img alt="" src="https://img.shields.io/npm/l/netlify-plugin-nx-skip-build">
  </a>
</p>

## Install

Install the module

```shell
npm i -D netlify-plugin-nx-skip-build
```

Add the plugin to `netlify.toml`

```toml
[[plugins]]
  package = "netlify-plugin-nx-skip-build"
```

That is all: no per-site configuration. The plugin works out which nx project a
site deploys from what Netlify passes it, in this order:

1. `PROJECT_NAME`, if you set it (an override, normally not needed).
2. The site's **package directory** (`apps/<app>` → `<app>`).
3. The site's **publish directory** (`dist/apps/<app>` → `<app>`).

If the derived name is not an nx project in the workspace, the site builds and
the log tells you to set `PROJECT_NAME`. It is never cancelled on a guess.

## How does it work?

In `onPreBuild` the plugin runs
`nx show projects --affected --base=<base> --head=$COMMIT_REF` and cancels the
build when the project is not in the list. Every step logs what it decided.

The base is the commit the site is serving now:

- **Production builds** read the published deploy's commit from the Netlify API
  (with the `NETLIFY_API_TOKEN` Netlify gives build plugins).
- **Deploy previews, branch deploys**, or when that lookup fails:
  `$CACHED_COMMIT_REF`.

`$CACHED_COMMIT_REF` alone is not safe on production. It is the commit of the
last build that saved a build cache, and a cancelled build saves none. Once a
site has skipped long enough for its cache to expire, Netlify sets it to the
second parent of a merge commit: the merged branch's tip, which has the same
files as the merge. nx then reports nothing affected, and the site would cancel
every release from then on.

A changed environment variable is not in the git diff. Say production serves
commit A, commits B and C did not touch the app and were skipped, and you then
change a variable in the Netlify UI and trigger a deploy: nx sees nothing
affected between A and C. So on production builds the plugin also reads the
site's build variables from the Netlify API and builds when any of them was
updated after the published deploy was created. If the variables cannot be read,
the log says so and git alone decides. Deploy previews and branch deploys are
not checked.

It fails open:

- If a commit is missing or `git`/`nx` errors, the site builds.
- If the base has exactly the same files as the new commit, the site builds: a
  new commit with no changes means the base is wrong, not that nothing changed.

A skipped deploy that should have shipped is worse than an unneeded build. Set
`NX_FORCE_DEPLOYMENT=true` to force one build.

When the change removes a project (its `project.json` is deleted and its
directory is gone), that project's files are left out of the affected check: the
plugin runs `nx show projects --affected --files=<the other changed files>`
instead, so removing one app does not rebuild every site. Turn this off with
`ignoreDeletedProjects = false` in `[plugins.inputs]`.

## Optional: skip even earlier with the `ignore` command

Build plugins run after the dependency install. To skip before it, also add the
`nx-skip-build-ignore` bin as Netlify's ignore command:

```toml
[build]
  ignore = "npx -y -p netlify-plugin-nx-skip-build@<version> nx-skip-build-ignore"
```

Use the same `<version>` as the plugin in your `package.json`, so the ignore
step and the plugin always make their decisions with the same code.

Netlify passes the ignore step neither the package nor the publish directory
(only `SITE_NAME`/`SITE_ID`, and the working directory is the repository root),
so this step **requires `PROJECT_NAME` on each site**; without it the step just
lets the build continue and the plugin decides. It skips only when every changed
file is inside **another app's** directory (`apps/<other-app>/`), and assumes no
app imports another app, which nx enforces by default. It cannot see changed
environment variables either: if it skips a redeploy you triggered for a new
variable value, set `NX_FORCE_DEPLOYMENT=true`, deploy, then remove it.

## Environment variables

All optional.

| Variable               | Used by        | Description                                                                               |
| ---------------------- | -------------- | ----------------------------------------------------------------------------------------- |
| `PROJECT_NAME`         | both           | Overrides the derived nx project name. Required only for the `ignore` command.            |
| `NX_FORCE_DEPLOYMENT`  | both           | `true` builds the site and skips all checks.                                              |
| `NX_SKIP_APPS_DIR`     | ignore command | The apps directory. Defaults to `apps`.                                                   |
| `NX_SKIP_PROJECT_ROOT` | ignore command | The project's directory. Defaults to `<NX_SKIP_APPS_DIR>/<PROJECT_NAME>`.                 |
| `NX_SKIP_IGNORE_PATHS` | ignore command | Comma-separated path prefixes that never trigger a build, e.g. `docs/,.github/,.claude/`. |

## Resources

- [netlify-blog](https://www.netlify.com/blog/2020/04/21/deploying-nx-monorepos-to-netlify/)
- [Netlify: ignore builds](https://docs.netlify.com/configure-builds/ignore-builds/)

## Changelog

See [CHANGELOG.md](CHANGELOG.md), or the
[GitHub Releases](https://github.com/f22hd/netlify-plugin-nx-skip-build/releases)
for every published version.

## Contribution

Your suggestions and contribution are very welcome to make this plugin helpful.
See [CONTRIBUTING.md](CONTRIBUTING.md) to get set up. Pull request titles must
follow [Conventional Commits](https://www.conventionalcommits.org) (`fix:`,
`feat:`, ...): the squashed title decides the next version and its changelog
entry.
