A Netlify Build plugin that skips not affected apps in your nx monorepo.

<p align="center">
  <a aria-label="npm version" href="https://www.npmjs.com/package/netlify-plugin-nx-skip-build">
    <img alt="" src="https://img.shields.io/npm/v/netlify-plugin-nx-skip-build">
  </a>
  <a aria-label="MIT License" href="https://www.npmjs.com/package/netlify-plugin-nx-skip-build">
    <img alt="" src="https://img.shields.io/npm/l/netlify-plugin-nx-skip-build">
  </a>
</p>

### Install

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

### How does it work?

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

It fails open:

- If a commit is missing or `git`/`nx` errors, the site builds.
- If the base has exactly the same files as the new commit, the site builds: a
  new commit with no changes means the base is wrong, not that nothing changed.

A skipped deploy that should have shipped is worse than an unneeded build. Set
`NX_FORCE_DEPLOYMENT=true` to force one build.

### Optional: build only the app that changed

By default every file in the change counts, as nx sees it. So a commit that
bumps a dependency for one app changes `package.json` and `package-lock.json`,
nx marks every project that uses that dependency, and their sites all build.
Removing a project does the same: nx owns no project for the deleted files, so
it marks every project.

To decide on the app's own changes only, list the files that must not trigger a
build on their own:

```toml
[[plugins]]
  package = "netlify-plugin-nx-skip-build"
  [plugins.inputs]
    ignoreFiles = [
      "package.json",
      "package-lock.json",
      "nx.json",
      "tsconfig.base.json",
      "libs/*/vite.config.ts",
      "**/*.md",
    ]
    ignoreDeletedProjects = true
```

- `ignoreFiles`: globs matched from the repository root (`*` stays inside one
  directory, `**/` spans any). The plugin drops the matching files and runs
  `nx show projects --affected --files=<the rest>`. If nothing is left, the site
  skips.
- `ignoreDeletedProjects`: drops the files of a project whose whole directory
  (under `projectDirs`, default `apps` and `libs`) is gone at the new commit.

The trade-off: a dependency upgrade meant for every app (a new React, a new
Vite) no longer rebuilds the others by itself. Use the deploy-all marker for
that.

### Deploy every site once

Put `[deploy all]` in a commit message, for example in the title of a pull
request you squash-merge. Every site whose deploy range contains that commit
builds, whatever nx says. Change the text with the `deployAllMarker` input, or
set it to `""` to turn it off. `NX_FORCE_DEPLOYMENT=true` still forces one site.

### Optional: skip even earlier with the `ignore` command

Build plugins run after the dependency install. To skip before it, also add the
`nx-skip-build-ignore` bin as Netlify's ignore command:

```toml
[build]
  ignore = "npx -y -p netlify-plugin-nx-skip-build@<version> nx-skip-build-ignore"
```

Netlify passes the ignore step neither the package nor the publish directory
(only `SITE_NAME`/`SITE_ID`, and the working directory is the repository root),
so this step **requires `PROJECT_NAME` on each site**; without it the step just
lets the build continue and the plugin decides. It skips only when every changed
file is inside **another app's** directory (`apps/<other-app>/`), and assumes no
app imports another app, which nx enforces by default.

### Environment variables

All optional.

| Variable               | Used by        | Description                                                                               |
| ---------------------- | -------------- | ----------------------------------------------------------------------------------------- |
| `PROJECT_NAME`         | both           | Overrides the derived nx project name. Required only for the `ignore` command.            |
| `NX_FORCE_DEPLOYMENT`  | both           | `true` builds the site and skips all checks.                                              |
| `NX_SKIP_APPS_DIR`     | ignore command | The apps directory. Defaults to `apps`.                                                   |
| `NX_SKIP_PROJECT_ROOT` | ignore command | The project's directory. Defaults to `<NX_SKIP_APPS_DIR>/<PROJECT_NAME>`.                 |
| `NX_SKIP_IGNORE_PATHS` | ignore command | Comma-separated path prefixes that never trigger a build, e.g. `docs/,.github/,.claude/`. |

### Resources

- [netlify-blog](https://www.netlify.com/blog/2020/04/21/deploying-nx-monorepos-to-netlify/)
- [Netlify: ignore builds](https://docs.netlify.com/configure-builds/ignore-builds/)

### Contribution

Your suggestions and contribution are very welcome to make this plugin helpful.
